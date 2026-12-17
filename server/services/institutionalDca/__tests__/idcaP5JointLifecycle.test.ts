// P5 — joint validation: P3 intelligent entries + P4 intelligent exits through
// the REAL Engine consumers against disposable PostgreSQL. Entries go through
// performEntryCheck + checkEntry (never direct repo handoff); exits through the
// real dispatchers handleActiveState / handleTrailingState / handleTpArmedState
// — the SIM sell commits via the single transactional port.
// Full cycle per arm: BUY → safety order → protection/TP arm → trailing →
// SMART/protection SELL → PnL/fees/wallet → restart → new cycle.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";
import { clearEntrySignalControllersForTest } from "../IdcaEntrySignalState";

const ports = vi.hoisted(() => ({
  series: vi.fn(async () => ({})),
  price: vi.fn(async () => 100),
  candles: vi.fn(async () => [] as any[]),
  send: vi.fn(() => { throw new Error("P5_REAL_ORDER_FORBIDDEN"); }),
}));
vi.mock("../../MarketDataService", () => ({ MarketDataService: { getPrice: ports.price, getCandles: ports.candles, getCandleSeries: ports.series } }));
vi.mock("../../exchanges/ExchangeFactory", () => ({ ExchangeFactory: { getTradingExchange: () => ({ placeOrder: ports.send, createOrder: ports.send }), getDataExchange: () => ({ isInitialized: () => false }), getDataExchangeType: () => "kraken", getTradingExchangeType: () => "kraken" } }));
vi.mock("../IdcaTelegramNotifier", () => new Proxy({}, {
  has: (_t, prop) => typeof prop === "string" && !["then", "catch", "finally"].includes(prop),
  get: (_t, prop) => {
    if (prop === "then" || prop === "catch" || prop === "finally" || typeof prop === "symbol") return undefined;
    return prop === "getNearZoneThresholdPct" ? () => 1 : vi.fn(async () => {});
  } }));

let h: Awaited<ReturnType<typeof startP1Database>>;
let repo: typeof import("../IdcaRepository");
let engine: typeof import("../IdcaEngine");

const HOUR = 3_600_000;
const V4_POLICY = {
  enabled: true, version: "idca_exit_v4_candidate",
  smartExitEnabled: true,
  smartExit: { exitScoreThresholdBase: 2, regimeThresholds: { TREND: 50, CHOP: 2, VOLATILE: 3 }, confirmationCycles: 1, feeBandPct: 0.5, minPositionAgeSec: 0 },
  adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4,
  profitLockEnabled: true, profitLockStartPct: 4, profitLockLockPct: 60,
};
const LEGACY_ENTRY = { enabled: false, version: "legacy", reboundVariant: "legacy" };
const LEGACY_EXIT = { enabled: false, version: "legacy" };
const V2_ENTRY = { enabled: true, version: "v2_candidate", reboundVariant: "a1c_combined", confluenceEnforcement: "diagnostic" };
// Variant that lets SMART EXIT win the OCO: adaptive trailing off so the only
// armed floors are BE + profit lock; a shallow drop keeps price above them.
const V4_SMART_FIRST = { ...V4_POLICY, adaptiveTrailingEnabled: false };
const ZERO_FEES = { simulationFeePct: "0", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 0 } } as any;

async function applySchema() {
  const fs = await import("node:fs");
  const { getTableName, getTableColumns } = await import("drizzle-orm");
  const schema = await import("../../../../shared/schema");
  const lines = fs.readFileSync("db/migrations/019_institutional_dca.sql", "utf8").split(String.fromCharCode(10));
  for (const table of [schema.institutionalDcaConfig, schema.institutionalDcaAssetConfigs, schema.institutionalDcaSimulationWallet, schema.institutionalDcaCycles, schema.institutionalDcaOrders, schema.institutionalDcaEvents]) {
    const name = getTableName(table), a = lines.findIndex(l => l.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)), b = lines.findIndex((l, i) => i > a && l.trim() === ");");
    if (a >= 0 && b > a) await h.raw.query(lines.slice(a, b + 1).join(String.fromCharCode(10)));
    else await h.raw.query(`CREATE TABLE IF NOT EXISTS ${name} (id serial primary key)`);
    for (const c of Object.values(getTableColumns(table)) as any[]) await h.raw.query(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
  }
}

async function resetState() {
  await h.raw.query("DELETE FROM institutional_dca_orders");
  await h.raw.query("DELETE FROM institutional_dca_events");
  await h.raw.query("DELETE FROM institutional_dca_cycles");
  await repo.updateSimulationWallet({ availableBalanceUsd: "1000", usedBalanceUsd: "0", totalOrdersSimulated: 0, totalCyclesSimulated: 0, realizedPnlUsd: "0" });
}

function flatCandles(close: number) {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  return Array.from({ length: 300 }, (_, i) => ({ time: now - (300 - i) * HOUR, open: close, high: close * 1.01, low: close * 0.99, close, volume: 10 }));
}

// Choppy bearish tape: oscillating decline — CHOP regime + deteriorating
// structure so the real SmartExitEngine scores an exit.
function choppyBearishCandles() {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const closes = [
    ...Array.from({ length: 24 }, (_, i) => 118 - i * 0.4),
    112, 114, 109, 112, 106, 110, 103, 107, 100, 104, 98, 102, 96,
  ];
  // Last candle = newest closed slot. The in-memory wipe before the exit
  // phase clears observation state, so this tape starts a fresh observation.
  return closes.map((c, i) => ({ time: now - (closes.length - i) * HOUR, open: c * 1.002, high: c * 1.008, low: c * 0.992, close: c, volume: 100 }));
}

async function wipeInMemoryExitState(cycleId: number) {
  const { idcaExitManager } = await import("../IdcaExitManager");
  const { resetIdcaCandidateExitState } = await import("../IdcaSmartExitPolicy");
  idcaExitManager.clearExitState(cycleId);
  resetIdcaCandidateExitState();
}

beforeAll(async () => {
  h = await startP1Database();
  await applySchema();
  repo = await import("../IdcaRepository");
  engine = await import("../IdcaEngine");
  await repo.getIdcaConfig();
  await repo.updateIdcaConfig({
    mode: "simulation", enabled: true, allocatedCapitalUsd: "1000",
    maxAssetExposurePct: "20", smartModeEnabled: true,
    simulationInitialBalanceUsd: "1000", simulationFeePct: "0", simulationSlippagePct: "0",
    ...ZERO_FEES,
  } as any);
  await repo.getSimulationWallet();
  for (const pair of ["BTC/USD", "ETH/USD"]) {
    await repo.getAssetConfig(pair);
    await repo.upsertAssetConfig(pair, {
      enabled: true, vwapEnabled: false, breakevenEnabled: true, protectionActivationPct: "1.00", beNetBufferPct: "0.30",
      trailingActivationPct: "3.50", trailingMarginPct: "1.50", takeProfitPct: "15.00",
      safetyOrderEnabled: true, safetyOrdersJson: [{ dipPct: 5, sizeMultiplier: 1 }],
      entryMode: "assisted_entry", requireReboundConfirmation: false, trailingBuyEnabled: false,
      trailingBuyLevel1ConfigJson: { enabled: false },
    } as any);
    const candles = flatCandles(110);
    ports.series.mockResolvedValue({ candles: candles.map(c => ({ ...c, openTime: c.time, closeTime: c.time + HOUR, isClosed: true })), gaps: 0, source: "kraken", origin: "live", quality: { validity: "valid", ageMs: 0, missing: [] } });
    ports.candles.mockResolvedValue(candles);
  }
}, 240000);
afterAll(async () => { if (h) await h.close(); }, 30000);

const pnl = (avg: number, price: number) => ((price - avg) / avg) * 100;

/** Real entry through performEntryCheck + checkEntry (P3 consumer). */
async function realEntry(pair: string, price: number, entryCandles?: any[]) {
  await repo.updateIdcaConfig(ZERO_FEES);
  const cfg = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(pair))!;
  const candles = entryCandles ?? flatCandles(110);
  engine.__setIdcaOhlcCacheForTest(pair, candles);
  ports.candles.mockResolvedValue(candles);
  const check = await engine.performEntryCheckForTest(pair, price, cfg, asset, "simulation");
  expect(check.allowed).toBe(true);
  await engine.checkEntryForTest(pair, price, cfg, asset, "simulation");
  const cycle = await repo.getActiveCycle(pair, "simulation");
  expect(cycle).not.toBeNull();
  return cycle!;
}

/** Real safety order through checkSafetyBuy (durable + wallet debit). */
async function realSafetyBuy(cycle: any, price: number) {
  const cfg = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(cycle.pair))!;
  const before = await repo.getCycleById(cycle.id);
  await engine.checkSafetyBuyForTest(cycle, price, cfg, asset, "simulation");
  const after = await repo.getCycleById(cycle.id);
  return { before, after };
}

interface LifecycleResult { cycle: any; sells: any[]; closeReason: string; pair: string }

/** Full cycle driven exclusively through real Engine consumers. */
async function runLifecycle(pair: string, opts: { smartExitTape?: boolean } = {}): Promise<LifecycleResult> {
  const cfg = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(pair))!;

  // ─── Entry: real checkEntry at a dip (base ~110 → buy at 100) ───
  // The disposable PG runs timezone=UTC (harness fix): naive `started_at`
  // server defaults now store UTC wall-clock and read back exactly —
  // position age is REAL, no persisted-date edits anywhere in this suite.
  const cycle = await realEntry(pair, 100);
  const walletAfterBuy = await repo.getSimulationWallet();
  expect(parseFloat(walletAfterBuy.usedBalanceUsd)).toBeGreaterThan(0);

  // ─── Safety order: real checkSafetyBuy below nextBuyPrice ───
  const { before: preSafety, after: postSafety } = await realSafetyBuy(cycle, 94);
  const safetyBought = postSafety && Number(postSafety.buyCount) > Number(preSafety?.buyCount ?? 0);
  let cur: any = safetyBought ? postSafety : cycle;

  // ─── Rise: protection arms (+1%), trailing activates (+3.5%) ───
  const avg = parseFloat(cur.avgEntryPrice);
  const trail = (p: number) => avg * (1 + p / 100);
  await engine.handleActiveStateForTest(cur, trail(1.5), pnl(avg, trail(1.5)), cfg, asset, "simulation");
  await engine.handleActiveStateForTest(cur, trail(4), pnl(avg, trail(4)), cfg, asset, "simulation");
  await engine.handleActiveStateForTest(cur, trail(8), pnl(avg, trail(8)), cfg, asset, "simulation");
  cur = await repo.getCycleById(cycle.id);
  expect(cur.protectionArmedAt).not.toBeNull();
  expect(cur.status).toBe("trailing_active");

  // ─── Restart proof BEFORE the exit: wipe memory, durable state must
  //     re-seed protection (checkpoint durable or cycle fields). ───
  await wipeInMemoryExitState(cycle.id);
  cur = await repo.getCycleById(cycle.id);
  expect(cur.status).toBe("trailing_active");

  // ─── Peak then deterioration — real dispatchers decide the exit. ───
  if (opts.smartExitTape) {
    const tape = choppyBearishCandles();
    engine.__setIdcaOhlcCacheForTest(pair, tape);
    ports.candles.mockResolvedValue(tape);
  }
  await engine.handleTrailingStateForTest(cur, trail(10), cfg, asset, "simulation");
  cur = await repo.getCycleById(cycle.id);
  if (opts.smartExitTape) {
    // Shallow drops above the protective floor — the smart candidate gets a
    // real chance to fire on deteriorating tape before hard protection hits.
    for (const pct of [9.4, 8.6, 7.8]) {
      if (cur.status === "closed") break;
      await engine.handleTrailingStateForTest(cur, trail(pct), cfg, asset, "simulation");
      cur = await repo.getCycleById(cycle.id);
    }
  }
  if (cur.status !== "closed") {
    await engine.handleTrailingStateForTest(cur, trail(7.5), cfg, asset, "simulation");
    cur = await repo.getCycleById(cycle.id);
  }
  if (cur.status !== "closed") {
    await engine.handleTrailingStateForTest(cur, trail(3), cfg, asset, "simulation");
    cur = await repo.getCycleById(cycle.id);
  }
  expect(cur.status).toBe("closed");
  expect(cur.closeReason).toBeTruthy();

  const sells = (await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id])).rows;
  expect(sells.length).toBe(1);
  expect(parseFloat(sells[0].price)).toBeGreaterThan(0);

  // ─── Restart AFTER the exit: closed cycle must NOT resurrect. ───
  await wipeInMemoryExitState(cycle.id);
  const refetched = await repo.getCycleById(cycle.id);
  await engine.handleTrailingStateForTest(refetched as any, trail(-30), cfg, asset, "simulation");
  const sellsAfter = (await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id])).rows[0].n;
  expect(sellsAfter).toBe(1);

  return { cycle: cur, sells, closeReason: cur.closeReason, pair };
}

async function setPolicies(entryPolicy: any, exitPolicy: any) {
  return repo.updateIdcaConfig({ entryUiJson: { entryPolicy, exitPolicy }, ...ZERO_FEES } as any);
}

/**
 * TANGO P6: a brand-new Node process attached to the SAME disposable PG —
 * the strongest restart proof: zero shared memory, all state must come from
 * durable rows. All real IO is denied; market data is patched empty (a cold
 * process has no candle cache, so discretionary smart exits cannot score —
 * only durable hard protection fires).
 */
function engineChildInspect(cycleIds: number[], reevals?: { pair?: string; cycleId: number; price: number }[]): Promise<any> {
  const script = `let realCalls=0;const deny=()=>{realCalls++;throw new Error('P6_CHILD_REAL_IO_FORBIDDEN');};
for(const name of ['node:http','node:https']){const h=await import(name);h.default.request=deny;h.default.get=deny;}
globalThis.fetch=deny;(await import('node:module')).syncBuiltinESMExports();
const {ExchangeFactory}=await import('./server/services/exchanges/ExchangeFactory.ts');
ExchangeFactory.getTradingExchange=deny;ExchangeFactory.getDataExchange=deny;
const {MarketDataService}=await import('./server/services/MarketDataService.ts');
const rv0=process.argv[2]?JSON.parse(process.argv[2]):[];MarketDataService.getPrice=async(pair)=>(rv0.find(r=>r.pair===pair)?.price)??rv0[0]?.price??0;MarketDataService.getCandles=async()=>[];MarketDataService.getCandleSeries=async()=>({candles:[],gaps:0,source:'none',origin:'cold',quality:{validity:'insufficient',ageMs:0,missing:['cold_process']}});
const engine=await import('./server/services/institutionalDca/IdcaEngine.ts');
const repo=await import('./server/services/institutionalDca/IdcaRepository.ts');
const {pool}=await import('./server/db.ts');
try{
 const cfg=await repo.getIdcaConfig();
 const ids=JSON.parse(process.argv[1]);
 const out={cycles:{},checkpoints:{},sells:{},wallet:null,realCalls:0,sellsAfterReeval:null,cycleAfterReeval:null};
 for(const id of ids){
  const c=await repo.getCycleById(id);
  out.cycles[id]=c?{pair:c.pair,status:c.status,closeReason:c.closeReason,totalQuantity:String(c.totalQuantity),capitalUsedUsd:String(c.capitalUsedUsd),avgEntryPrice:String(c.avgEntryPrice),buyCount:c.buyCount,totalCostBasisUsd:String(c.totalCostBasisUsd),realizedPnlUsd:String(c.realizedPnlUsd),protectionArmedAt:!!c.protectionArmedAt}:null;
  out.checkpoints[id]=(await repo.getLatestExitProtectionCheckpoint(id,c?.pair,c?.mode))??null;
  out.sells[id]=(await pool.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'",[id])).rows[0].n;
 }
 out.wallet=await repo.getSimulationWallet();
 const rvs=process.argv[2]?JSON.parse(process.argv[2]):[];
 out.afterReeval={};
 for(const rv of rvs){
  const c=await repo.getCycleById(rv.cycleId);const a=await repo.getAssetConfig(c.pair);
  await engine.handleTrailingStateForTest(c,rv.price,cfg,a,'simulation');
  const after=await repo.getCycleById(rv.cycleId);
  out.afterReeval[rv.cycleId]={status:after.status,closeReason:after.closeReason,capitalUsedUsd:String(after.capitalUsedUsd),realizedPnlUsd:String(after.realizedPnlUsd),sells:(await pool.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'",[rv.cycleId])).rows[0].n};
 }
 out.realCalls=realCalls;
 console.log('P6_CHILD:'+JSON.stringify(out));
}finally{await pool.end();}`;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script, JSON.stringify(cycleIds), reevals ? JSON.stringify(reevals) : ""], { env: { ...process.env, NODE_ENV: "test" }, timeout: 90000 });
    let out = "", err = "";
    p.stdout.on("data", b => out += b); p.stderr.on("data", b => err += b); p.on("error", reject);
    p.on("close", code => {
      if (code !== 0) return reject(new Error(`P6 child ${code}: ${err} ${out}`));
      const line = out.split(String.fromCharCode(10)).find(l => l.startsWith("P6_CHILD:"));
      if (!line) return reject(new Error(`P6 child missing proof: ${out} ${err}`));
      resolve(JSON.parse(line.slice("P6_CHILD:".length)));
    });
  });
}

describe("P5 joint lifecycle — real Engine + disposable PostgreSQL", () => {
  it("combo legacy/legacy: full BTC cycle through real entry + dispatcher exits", async () => {
    await resetState();
    await setPolicies(LEGACY_ENTRY, LEGACY_EXIT);
    const r = await runLifecycle("BTC/USD");
    expect(r.closeReason).toBeTruthy();
    const orders = (await h.raw.query("SELECT side FROM institutional_dca_orders WHERE cycle_id=$1 ORDER BY id", [r.cycle.id])).rows;
    expect(orders[0].side).toBe("buy");
    expect(orders[orders.length - 1].side).toBe("sell");
    // Accounting invariant on close: zero quantity with zero capital.
    expect(parseFloat(r.cycle.totalQuantity)).toBe(0);
    expect(parseFloat(r.cycle.capitalUsedUsd)).toBe(0);
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("combo V2/legacy: V2 entry controller drives the buy, legacy exits close", async () => {
    await resetState();
    clearEntrySignalControllersForTest();
    await setPolicies(V2_ENTRY, LEGACY_EXIT);
    const cfg = await repo.getIdcaConfig();
    await engine.recoverEntrySignals(cfg);
    const r = await runLifecycle("ETH/USD");
    expect(r.closeReason).toBeTruthy();
    expect(r.sells.length).toBe(1);
    // Entry evidence: durable signal id bound to the cycle.
    expect((r.cycle.basePriceMetaJson as any)?.entrySignalId).toBeTruthy();
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("combo legacy/V4: SMART EXIT is a REAL sell motive — OCO candidate decides the close", async () => {
    await resetState();
    await setPolicies(LEGACY_ENTRY, V4_SMART_FIRST);
    const r = await runLifecycle("BTC/USD", { smartExitTape: true });
    expect(r.closeReason).toBeTruthy();
    expect(r.closeReason).toBe("smart_exit");
    // Durable protection checkpoint evidence for the candidate arm.
    const cps = (await h.raw.query("SELECT payload_json FROM institutional_dca_events WHERE cycle_id=$1 AND event_type='exit_protection_checkpoint'", [r.cycle.id])).rows;
    expect(cps.length).toBeGreaterThanOrEqual(1);
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("combo V2/V4: simultaneous BTC+ETH full cycles on a shared wallet, restart-safe", async () => {
    await resetState();
    clearEntrySignalControllersForTest();
    await setPolicies(V2_ENTRY, V4_POLICY);
    const cfg = await repo.getIdcaConfig();
    await engine.recoverEntrySignals(cfg);
    const [btc, eth] = await Promise.all([
      runLifecycle("BTC/USD", { smartExitTape: true }),
      runLifecycle("ETH/USD"),
    ]);
    for (const r of [btc, eth]) {
      expect(r.sells.length).toBe(1);
      expect(r.closeReason).toBeTruthy();
      expect(parseFloat(r.cycle.capitalUsedUsd)).toBe(0);
    }
    // Shared wallet conservation: available + occupied == initial + realized PnL.
    const wallet = await repo.getSimulationWallet();
    const avail = parseFloat(wallet.availableBalanceUsd);
    const used = parseFloat(wallet.usedBalanceUsd);
    const realized = parseFloat(wallet.realizedPnlUsd ?? "0");
    expect(used).toBe(0);
    expect(avail + used).toBeCloseTo(1000 + realized, 2);
    // New cycle after restart: real entry again on the same pair.
    clearEntrySignalControllersForTest();
    await engine.recoverEntrySignals(await repo.getIdcaConfig());
    const second = await realEntry("BTC/USD", 100);
    expect(second.id).not.toBe(btc.cycle.id);
    expect(parseFloat((await repo.getSimulationWallet()).usedBalanceUsd)).toBeGreaterThan(0);
    expect(ports.send).not.toHaveBeenCalled();
  }, 180000);

  it("combo V2/V4: REAL Trailing Buy L1 arm+confirm, mandatory safety, new Node process pre/post commit, non-zero fees", async () => {
    await resetState();
    clearEntrySignalControllersForTest();
    await setPolicies(V2_ENTRY, V4_POLICY);
    // TANGO: entry and exit fees must be non-zero in this scenario.
    await repo.updateIdcaConfig({ simulationFeePct: "1.00", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 1 }, maxAssetExposurePct: "80" } as any);
    // The disposable PG now runs timezone=UTC (harness fix — server-side
    // defaults used to store local wall-clock, read back ~1h ahead). The
    // inter-buy cooldown is disabled by REAL config (its actual knob), not
    // by rewriting persisted timestamps after the buys.
    await repo.upsertAssetConfig("BTC/USD", {
      trailingBuyEnabled: true, cooldownMinutesBetweenBuys: 0,
      trailingBuyLevel1ConfigJson: { enabled: true, triggerLevel: 0, triggerMode: "dip_pct", trailingMode: "rebound_pct", trailingValue: 0.5, maxWaitMinutes: 30, cancelOnRecovery: true, minVolumeCheck: false, confirmWithVwap: false },
    } as any);
    await repo.upsertAssetConfig("ETH/USD", { cooldownMinutesBetweenBuys: 0 } as any);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await engine.recoverEntrySignals(cfg);
    const controller = engine.getEngineEntrySignalController("BTC/USD", cfg, asset, "simulation")!;
    engine.__setIdcaOhlcCacheForTest("BTC/USD", flatCandles(110));
    const price: Record<string, number> = { "BTC/USD": 100, "ETH/USD": 100 };
    (ports.price as any).mockImplementation(async (pair: string) => price[pair] ?? 100);

    const equity = async () => {
      const w = await repo.getSimulationWallet();
      return { avail: parseFloat(w.availableBalanceUsd), used: parseFloat(w.usedBalanceUsd), realized: parseFloat(w.realizedPnlUsd ?? "0") };
    };

    // ─── Trailing Buy L1: ARM at the activation zone (no buy yet) ───
    await engine.evaluatePairForTest("BTC/USD", cfg, "simulation");
    const armed = controller.manager.getState("BTC/USD");
    expect(armed?.armed).toBe(true);
    expect(await repo.getActiveCycle("BTC/USD", "simulation")).toBeFalsy();

    // ─── ETH enters concurrently on the SAME shared wallet (BTC/ETH scenario).
    //     Must enter BEFORE the BTC dip deepens past 10% — the real
    //     btc_breakdown_blocks_eth guard would (correctly) block it. ───
    engine.__setIdcaOhlcCacheForTest("ETH/USD", flatCandles(110));
    const ethCheck = await engine.performEntryCheckForTest("ETH/USD", 100, cfg, (await repo.getAssetConfig("ETH/USD"))!, "simulation");
    expect(ethCheck.allowed).toBe(true);
    await engine.checkEntryForTest("ETH/USD", 100, cfg, (await repo.getAssetConfig("ETH/USD"))!, "simulation");
    const ethCycle = await repo.getActiveCycle("ETH/USD", "simulation");
    expect(ethCycle).not.toBeNull();
    const ethAsset = (await repo.getAssetConfig("ETH/USD"))!;

    // ─── Keep falling: localLow tracks down ───
    price["BTC/USD"] = 98;
    await engine.evaluatePairForTest("BTC/USD", cfg, "simulation");
    expect(controller.manager.isArmed("BTC/USD")).toBe(true);
    expect(controller.manager.getState("BTC/USD")?.localLow).toBeCloseTo(98, 4);

    // ─── Rebound ≥ trailingValue (0.5%): trailing CONFIRMS → real buy ───
    price["BTC/USD"] = 98.6;
    await engine.evaluatePairForTest("BTC/USD", cfg, "simulation");
    const cycle = await repo.getActiveCycle("BTC/USD", "simulation");
    expect(cycle).not.toBeNull();
    // Position maturity comes from the real clock now (UTC harness fix);
    // last_buy_at reads back exactly — no persisted-date edits anywhere.

    let step = await equity();
    expect(step.used).toBeGreaterThan(0);
    // Conservation with non-zero entry fee: the fee debits inside `used`.
    expect(step.avail + step.used).toBeCloseTo(1000 + step.realized, 2);
    const buy0 = (await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='buy' ORDER BY id", [cycle!.id])).rows;
    expect(buy0.length).toBe(1);
    expect(parseFloat(buy0[0].fees_usd)).toBeGreaterThan(0);
    expect((cycle!.basePriceMetaJson as any)?.entrySignalId).toBeTruthy();
    step = await equity();
    expect(step.avail + step.used).toBeCloseTo(1000 + step.realized, 2);

    // ─── Safety orders are MANDATORY in this scenario (TANGO), both pairs ───
    for (const [cyc, asst] of [[cycle!, asset], [ethCycle!, ethAsset]] as const) {
      const cur1 = (await repo.getCycleById(cyc.id))!;
      const { after: postSafety } = await realSafetyBuy(cur1, parseFloat(String(cur1.avgEntryPrice)) * 0.93);
      expect(postSafety).not.toBeNull();
      expect(Number(postSafety!.buyCount)).toBe(Number(cur1.buyCount) + 1);
      const buys = (await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='buy'", [cyc.id])).rows[0].n;
      expect(buys).toBe(2);
      step = await equity();
      expect(step.avail + step.used).toBeCloseTo(1000 + step.realized, 2);
    }

    // ─── Rise: protection arms, trailing activates on BOTH cycles ───
    const drive = async (cyc: any, asst: any) => {
      let cur: any = await repo.getCycleById(cyc.id);
      const avg = parseFloat(cur.avgEntryPrice);
      const trail = (p: number) => avg * (1 + p / 100);
      await engine.handleActiveStateForTest(cur, trail(1.5), pnl(avg, trail(1.5)), cfg, asst, "simulation");
      await engine.handleActiveStateForTest(cur, trail(4), pnl(avg, trail(4)), cfg, asst, "simulation");
      await engine.handleActiveStateForTest(cur, trail(8), pnl(avg, trail(8)), cfg, asst, "simulation");
      cur = await repo.getCycleById(cyc.id);
      expect(cur.status).toBe("trailing_active");
      return { cur, avg, trail };
    };
    const btc = await drive(cycle!, asset);
    const eth = await drive(ethCycle!, ethAsset);

    // ─── NEW NODE PROCESS #1 (pre-commit): durable checkpoint must carry the
    //     CURRENT economic identity (post-safety qty/cost/buyCount) per cycle. ───
    const cold1 = await engineChildInspect([cycle!.id, ethCycle!.id]);
    expect(cold1.realCalls).toBe(0);
    for (const cid of [cycle!.id, ethCycle!.id]) {
      expect(cold1.cycles[cid].status).toBe("trailing_active");
      const cp = cold1.checkpoints[cid];
      expect(cp).not.toBeNull();
      expect(cp.floor).toBeGreaterThan(0);
      const ek = `${Number(cold1.cycles[cid].avgEntryPrice)}|${Number(cold1.cycles[cid].totalQuantity)}|${Number(cold1.cycles[cid].buyCount)}|${Number(cold1.cycles[cid].totalCostBasisUsd)}`;
      expect(cp.economicKey).toBe(ek);
    }

    // ─── Durable read AND write failures each block a NEW discretionary
    //     decision (fail-closed): deteriorating tape where only smart_exit
    //     could fire above the armed floors. ───
    const tape = choppyBearishCandles();
    engine.__setIdcaOhlcCacheForTest("BTC/USD", tape);
    ports.candles.mockResolvedValue(tape);
    await engine.handleTrailingStateForTest(btc.cur, btc.trail(10), cfg, asset, "simulation"); // peak: lifts the hard floor
    const floorPersisted = (await repo.getLatestExitProtectionCheckpoint(cycle!.id, "BTC/USD", "simulation"))!.floor;
    const { getIdcaCandidateLastDiagnostics } = await import("../IdcaSmartExitPolicy");
    let cur: any = await repo.getCycleById(cycle!.id);
    const readSpy = vi.spyOn(repo, "getLatestExitProtectionCheckpoint").mockRejectedValue(new Error("P6_DURABLE_READ_DOWN"));
    try {
      await engine.handleTrailingStateForTest(cur, btc.trail(9.4), cfg, asset, "simulation");
      // The failure claim is only proven if the read path was REALLY invoked.
      expect(readSpy).toHaveBeenCalled();
      cur = await repo.getCycleById(cycle!.id);
      expect(cur.status).not.toBe("closed"); // smart suppressed; price above hard floors
      expect(getIdcaCandidateLastDiagnostics("BTC/USD")?.smartExitStatus).toBe("durable_state_uncertain");
    } finally { readSpy.mockRestore(); }
    const writeSpy = vi.spyOn(repo, "recordExitProtectionCheckpoint").mockRejectedValue(new Error("P6_DURABLE_WRITE_DOWN"));
    try {
      // A NEW peak (above the recorded high) is what forces the durable
      // floor WRITE path — without it the checkpoint is only read. Its
      // failure must suppress discretionary smart_exit while the cycle
      // stays above the armed hard floors.
      await engine.handleTrailingStateForTest(cur, btc.trail(11), cfg, asset, "simulation");
      expect(writeSpy).toHaveBeenCalled();
      cur = await repo.getCycleById(cycle!.id);
      expect(cur.status).not.toBe("closed"); // writeUncertain suppresses discretionary too
      expect(getIdcaCandidateLastDiagnostics("BTC/USD")?.durableWrite).toBe("failed");
    } finally { writeSpy.mockRestore(); }
    // Retry on healthy storage persists the raised floor — durable state
    // recovers by itself on the next real evaluation.
    const flatTape = flatCandles(110);
    engine.__setIdcaOhlcCacheForTest("BTC/USD", flatTape);
    ports.candles.mockResolvedValue(flatTape);
    await engine.handleTrailingStateForTest(cur, btc.trail(11), cfg, asset, "simulation");
    cur = await repo.getCycleById(cycle!.id);
    expect(cur.status).not.toBe("closed");
    const floorRetried = (await repo.getLatestExitProtectionCheckpoint(cycle!.id, "BTC/USD", "simulation"))!.floor;
    expect(floorRetried).toBeGreaterThan(floorPersisted);

    // ETH gets its own peak so the durable hard floor sits above the re-eval
    // price (same protective-trailing geometry as BTC).
    await engine.handleTrailingStateForTest(eth.cur, eth.trail(10), cfg, ethAsset, "simulation");

    // ─── TWO NEW NODE PROCESSES IN PARALLEL (post-commit consumers): each
    //     fresh process restores hard protection purely from durable rows on
    //     the SAME shared wallet and sells its own cycle ONCE. Genuine
    //     concurrency: the port's advisory locks + row locks serialize the
    //     two credits; the wallet must conserve afterwards. ───
    const [cold2Btc, cold2Eth] = await Promise.all([
      engineChildInspect([cycle!.id], [{ pair: "BTC/USD", cycleId: cycle!.id, price: btc.trail(7.5) }]),
      engineChildInspect([ethCycle!.id], [{ pair: "ETH/USD", cycleId: ethCycle!.id, price: eth.trail(7.5) }]),
    ]);
    for (const [cold2, cid] of [[cold2Btc, cycle!.id], [cold2Eth, ethCycle!.id]] as const) {
      expect(cold2.realCalls).toBe(0);
      expect(cold2.afterReeval[cid].status).toBe("closed");
      expect(cold2.afterReeval[cid].closeReason).toBeTruthy();
      expect(cold2.afterReeval[cid].sells).toBe(1);
    }

    // ─── Post-commit verification in the parent: wallet conservation,
    //     non-zero sell fees, clean accounting per cycle. ───
    for (const cid of [cycle!.id, ethCycle!.id]) {
      cur = await repo.getCycleById(cid);
      expect(cur.status).toBe("closed");
      expect(parseFloat(cur.totalQuantity)).toBe(0);
      expect(parseFloat(cur.capitalUsedUsd)).toBe(0);
      const sells = (await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cid])).rows;
      expect(sells.length).toBe(1);
      expect(parseFloat(sells[0].fees_usd)).toBeGreaterThan(0);
      expect(parseFloat(sells[0].net_value_usd)).toBeLessThan(parseFloat(sells[0].gross_value_usd));
    }
    step = await equity();
    expect(step.used).toBe(0);
    expect(step.avail + step.used).toBeCloseTo(1000 + step.realized, 2);

    // ─── New entry after the post-commit cold process: real entry on the
    //     same pair. (Cold-process evidence only — the scheduler itself was
    //     never running, so no scheduler-restart claim is made.) ───
    clearEntrySignalControllersForTest();
    await repo.upsertAssetConfig("BTC/USD", { trailingBuyLevel1ConfigJson: { enabled: false }, trailingBuyEnabled: false } as any);
    await engine.recoverEntrySignals(await repo.getIdcaConfig());
    const second = await realEntry("BTC/USD", 100);
    expect(second.id).not.toBe(cycle!.id);
    step = await equity();
    expect(step.used).toBeGreaterThan(0);
    expect(step.avail + step.used).toBeCloseTo(1000 + step.realized, 2);
    expect(ports.send).not.toHaveBeenCalled();
  }, 240000);
});
