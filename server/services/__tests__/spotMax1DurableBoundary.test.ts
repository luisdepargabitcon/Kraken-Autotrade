// MAX1 — durable revalidation under the shared advisory lock, proven across
// INDEPENDENT Node processes on the same disposable PG: two concurrent
// persistAndReserve calls for the same pair must produce exactly ONE
// reservation; the loser fails closed inside the transactional boundary
// (account_live_buy_reservation advisory lock), not via the in-process mutex.
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { startP1Database } from "./p1IsolatedPostgres";

let h: Awaited<ReturnType<typeof startP1Database>>;

async function applyFixture() {
  // Test-owned minimal fixture — ensayo DDL on disposable PG only, NOT a
  // product migration. Columns = those touched by persistAndReserve + MAX1.
  await h.raw.query(`CREATE TABLE IF NOT EXISTS bot_config (
    id serial primary key,
    spot_real_reserved_capital_usd numeric DEFAULT 0,
    updated_at timestamptz DEFAULT now()
  )`);
  await h.raw.query(`INSERT INTO bot_config (spot_real_reserved_capital_usd) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM bot_config)`);
  await h.raw.query(`CREATE TABLE IF NOT EXISTS order_intents (
    id serial primary key,
    client_order_id text UNIQUE,
    exchange text, pair text, side text, volume text, status text,
    internal_intent_id text, engine_owner text, policy_version text,
    execution_mode text, lot_id text, requested_price text, order_type text,
    reason text, reserved_quote_usd text, reserved_quote_currency text,
    exchange_order_id text
  )`);
  await h.raw.query(`CREATE TABLE IF NOT EXISTS open_positions (
    id serial primary key,
    lot_id text, client_order_id text, pair text, status text,
    policy_version text, engine_owner text, execution_mode text
  )`);
}

beforeAll(async () => {
  h = await startP1Database();
  await applyFixture();
}, 120_000);

afterAll(async () => { await h?.close(); });

function childReserve(internalIntentId: string, clientOrderId: string, pair = "BTC/USD", notionalUsd = 100, grossQuoteBalance = 10000): Promise<any> {
  const script = `let realCalls=0;const deny=()=>{realCalls++;throw new Error('MAX1_CHILD_REAL_IO_FORBIDDEN');};
for(const name of ['node:http','node:https']){const h=await import(name);h.default.request=deny;h.default.get=deny;}
globalThis.fetch=deny;(await import('node:module')).syncBuiltinESMExports();
const {ExchangeFactory}=await import('./server/services/exchanges/ExchangeFactory.ts');
ExchangeFactory.getTradingExchange=deny;ExchangeFactory.getDataExchange=deny;
const engine=await import('./server/services/spot/spotEngine.ts');
const {pool}=await import('./server/db.ts');
const [iid,coid,pair,notional,balance]=process.argv.slice(1);
const out={iid,kind:null,error:null,realCalls:0};
try{
 const r=await engine._persistAndReserveRealEntryIntentAtomicForTest(
  {internalIntentId:iid,pair,side:'BUY',requestedQty:0.01,requestedPrice:null,
   orderType:'MARKET',executionMode:'REAL',lotId:null,reason:'max1-durable-child'},
  coid,'revolutx',Number(notional),Number(balance),'USD');
 out.kind=r.kind;
}catch(e){out.error=String(e.message||e);}
out.realCalls=realCalls;
console.log('MAX1_CHILD:'+JSON.stringify(out));
await pool.end();`;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script, internalIntentId, clientOrderId, pair, String(notionalUsd), String(grossQuoteBalance)], {
      env: { ...process.env, NODE_ENV: "test" }, timeout: 120_000,
    });
    let out = "", err = "";
    p.stdout.on("data", b => out += b); p.stderr.on("data", b => err += b); p.on("error", reject);
    p.on("close", code => {
      if (code !== 0) return reject(new Error(`MAX1 child ${code}: ${err} ${out}`));
      const line = out.split(String.fromCharCode(10)).find(l => l.startsWith("MAX1_CHILD:"));
      if (!line) return reject(new Error(`MAX1 child missing proof: ${out} ${err}`));
      resolve(JSON.parse(line.slice("MAX1_CHILD:".length)));
    });
  });
}

let winnerIid = "";
let winnerCoid = "";

describe("MAX1 durable boundary — independent Node processes on disposable PG", () => {
  it("two concurrent same-pair reserves → exactly one CREATED, one MAX1 block", async () => {
    const [a, b] = await Promise.all([
      childReserve("entry:child-a", "coid-child-a"),
      childReserve("entry:child-b", "coid-child-b"),
    ]);
    const kinds = [a, b].map(r => r.kind ?? `ERR:${r.error}`);
    const created = [a, b].filter(r => r.kind === "CREATED").length;
    const blocked = [a, b].filter(r => /MAX1 pair limit reached inside reservation lock/.test(r.error ?? "")).length;
    expect(created).toBe(1);
    expect(blocked).toBe(1);
    // Orden 7850007060 §I: winner identity comes from the PERSISTED row /
    // observed child output — never assume child-a won the race.
    const winner = [a, b].find(r => r.kind === "CREATED")!;
    winnerIid = winner.iid;
    winnerCoid = `coid-${winner.iid.replace("entry:", "")}`;
    const rows = await h.raw.query("SELECT client_order_id, internal_intent_id, status, reserved_quote_usd FROM order_intents WHERE pair='BTC/USD'");
    expect(rows.rows.length).toBe(1);
    expect(rows.rows[0].client_order_id).toBe(winnerCoid);
    expect(rows.rows[0].internal_intent_id).toBe(winnerIid);
    const reserved = await h.raw.query("SELECT spot_real_reserved_capital_usd::text AS r FROM bot_config LIMIT 1");
    expect(Number(reserved.rows[0].r)).toBe(100);
    // No venue/HTTP IO in either child.
    expect(a.realCalls + b.realCalls).toBe(0);
  }, 180_000);

  it("replay of the OBSERVED winner intent is idempotent — even with budget exhausted by its own reservation", async () => {
    // Orden 7850007060 §I: gross balance == own reservation → the capital gate
    // would reject a NEW intent, but the replay must resolve EXISTING_ACTIVE
    // via the early idempotent check (ACK-lost semantics, fail-closed kept).
    const r = await childReserve(winnerIid, winnerCoid, "BTC/USD", 100, 100);
    expect(r.kind).toBe("EXISTING_ACTIVE");
    expect(r.error).toBeNull();
  }, 120_000);

  it("a NEW intent behind the winner's occupancy is still MAX1-blocked", async () => {
    const r = await childReserve("entry:child-c", "coid-child-c");
    expect(/MAX1 pair limit reached inside reservation lock/.test(r.error ?? "")).toBe(true);
  }, 120_000);

  it("NOT EXISTS dedup only covers the set countOpenLotsForPair counts — foreign position does NOT hide an in-flight intent", async () => {
    // In-flight LTC/USD intent shares lot_id with a FOREIGN open_position
    // (pair BTC/USD — outside the pair+policy set counted by
    // countOpenLotsForPair). Before the fix the intent was suppressed and the
    // position not counted → occupancy 0 → CREATED. Now: intent still counts.
    await h.raw.query(`INSERT INTO order_intents (client_order_id, exchange, pair, side, volume, status, internal_intent_id, engine_owner, execution_mode, lot_id, reserved_quote_usd)
      VALUES ('coid-ltc-foreign','revolutx','LTC/USD','buy','0.01','pending','entry:ltc-foreign','SPOT_CANONICAL','REAL','lot-shared-1','50')`);
    await h.raw.query(`INSERT INTO open_positions (lot_id, client_order_id, pair, status, policy_version, engine_owner, execution_mode)
      VALUES ('lot-shared-1','coid-ltc-foreign','BTC/USD','OPEN','SPOT-1.0.0-20260812','x','REAL')`);
    // Same check with wrong policy_version on same pair:
    await h.raw.query(`INSERT INTO order_intents (client_order_id, exchange, pair, side, volume, status, internal_intent_id, engine_owner, execution_mode, lot_id, reserved_quote_usd)
      VALUES ('coid-doge-foreign','revolutx','DOGE/USD','buy','0.01','pending','entry:doge-foreign',NULL,'REAL','lot-shared-2','50')`);
    await h.raw.query(`INSERT INTO open_positions (lot_id, client_order_id, pair, status, policy_version, engine_owner, execution_mode)
      VALUES ('lot-shared-2','coid-doge-foreign','DOGE/USD','OPEN','LEGACY-POLICY','x','REAL')`);
    const [ltc, doge] = await Promise.all([
      childReserve("entry:ltc-new", "coid-ltc-new", "LTC/USD"),
      childReserve("entry:doge-new", "coid-doge-new", "DOGE/USD"),
    ]);
    expect(/MAX1 pair limit reached inside reservation lock/.test(ltc.error ?? "")).toBe(true);
    expect(/MAX1 pair limit reached inside reservation lock/.test(doge.error ?? "")).toBe(true);
  }, 180_000);

  it("different pair is not blocked by BTC/USD occupancy", async () => {
    const script2 = `let realCalls=0;const deny=()=>{realCalls++;throw new Error('MAX1_CHILD_REAL_IO_FORBIDDEN');};
for(const name of ['node:http','node:https']){const h=await import(name);h.default.request=deny;h.default.get=deny;}
globalThis.fetch=deny;(await import('node:module')).syncBuiltinESMExports();
const {ExchangeFactory}=await import('./server/services/exchanges/ExchangeFactory.ts');
ExchangeFactory.getTradingExchange=deny;ExchangeFactory.getDataExchange=deny;
const engine=await import('./server/services/spot/spotEngine.ts');
const {pool}=await import('./server/db.ts');
const out={kind:null,error:null};
try{
 const r=await engine._persistAndReserveRealEntryIntentAtomicForTest(
  {internalIntentId:'entry:eth-1',pair:'ETH/USD',side:'BUY',requestedQty:0.1,requestedPrice:null,
   orderType:'MARKET',executionMode:'REAL',lotId:null,reason:'max1-durable-child-eth'},
  'coid-eth-1','revolutx',100,10000,'USD');
 out.kind=r.kind;
}catch(e){out.error=String(e.message||e);}
console.log('MAX1_CHILD:'+JSON.stringify(out));
await pool.end();`;
    const r = await new Promise<any>((resolve, reject) => {
      const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script2], {
        env: { ...process.env, NODE_ENV: "test" }, timeout: 120_000,
      });
      let out = "", err = "";
      p.stdout.on("data", b => out += b); p.stderr.on("data", b => err += b); p.on("error", reject);
      p.on("close", code => {
        if (code !== 0) return reject(new Error(`MAX1 eth child ${code}: ${err} ${out}`));
        const line = out.split(String.fromCharCode(10)).find(l => l.startsWith("MAX1_CHILD:"));
        if (!line) return reject(new Error(`MAX1 eth child missing proof: ${out} ${err}`));
        resolve(JSON.parse(line.slice("MAX1_CHILD:".length)));
      });
    });
    expect(r.kind).toBe("CREATED");
    expect(r.error).toBeNull();
  }, 180_000);
});
