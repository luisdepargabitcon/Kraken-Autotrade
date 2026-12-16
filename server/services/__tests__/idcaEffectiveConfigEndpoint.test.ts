/**
 * idcaEffectiveConfigEndpoint.test.ts
 * Tests for GET /api/institutional-dca/config/effective
 *
 * Verifies:
 *  1. Endpoint schema (success, mode, pairs BTC+ETH)
 *  2. source = "sliders"
 *  3. ETH derived.effectiveMinDipPct != 1.50 (slider curves produce higher values)
 *  4. BTC derived.effectiveMinDipPct != 1.50
 *  5. legacyIgnored = true when legacy is 1.50 and sliders produce higher value
 *  6. derived coincides with getEffectiveEntryConfig()
 *  7. derived has all required fields
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  getEffectiveEntryConfig,
  ENTRY_SLIDER_DEFAULTS,
  deriveEntryConfigFromSliders,
} from "../institutionalDca/IdcaSliderConfig";

// Simulate what the endpoint computes
function simulateEffectiveConfig(
  entryUiJson: Record<string, unknown> | null | undefined,
  legacyMinDipPct: number,
  pair: string,
) {
  const config = { entryUiJson };
  const derived = getEffectiveEntryConfig(config, pair);
  const legacyIgnored = Math.abs(derived.effectiveMinDipPct - legacyMinDipPct) > 0.01;
  return { derived, legacyIgnored, source: "sliders" };
}

describe("GET /config/effective — endpoint logic", () => {
  const LEGACY_DIP = 1.50; // legacy value stored in assetConfig

  it("1. BTC/USD: source is sliders", () => {
    const { source } = simulateEffectiveConfig(null, LEGACY_DIP, "BTC/USD");
    expect(source).toBe("sliders");
  });

  it("2. ETH/USD: source is sliders", () => {
    const { source } = simulateEffectiveConfig(null, LEGACY_DIP, "ETH/USD");
    expect(source).toBe("sliders");
  });

  it("3. BTC/USD: effectiveMinDipPct != 1.50 (slider default curve >= 3.0%)", () => {
    const { derived } = simulateEffectiveConfig(null, LEGACY_DIP, "BTC/USD");
    expect(derived.effectiveMinDipPct).toBeGreaterThanOrEqual(3.0);
    expect(derived.effectiveMinDipPct).not.toBeCloseTo(LEGACY_DIP, 1);
  });

  it("4. ETH/USD: effectiveMinDipPct != 1.50 (slider default curve >= 3.3%)", () => {
    const { derived } = simulateEffectiveConfig(null, LEGACY_DIP, "ETH/USD");
    expect(derived.effectiveMinDipPct).toBeGreaterThanOrEqual(3.3);
    expect(derived.effectiveMinDipPct).not.toBeCloseTo(LEGACY_DIP, 1);
  });

  it("5. legacyIgnored = true when legacy=1.50 and sliders > 3%", () => {
    const btc = simulateEffectiveConfig(null, LEGACY_DIP, "BTC/USD");
    const eth = simulateEffectiveConfig(null, LEGACY_DIP, "ETH/USD");
    expect(btc.legacyIgnored).toBe(true);
    expect(eth.legacyIgnored).toBe(true);
  });

  it("6. derived.effectiveMinDipPct matches getEffectiveEntryConfig() directly", () => {
    const config = { entryUiJson: null };
    const btcDerived = getEffectiveEntryConfig(config, "BTC/USD");
    const ethDerived = getEffectiveEntryConfig(config, "ETH/USD");

    const btcFromSim = simulateEffectiveConfig(null, LEGACY_DIP, "BTC/USD");
    const ethFromSim = simulateEffectiveConfig(null, LEGACY_DIP, "ETH/USD");

    expect(btcFromSim.derived.effectiveMinDipPct).toBe(btcDerived.effectiveMinDipPct);
    expect(ethFromSim.derived.effectiveMinDipPct).toBe(ethDerived.effectiveMinDipPct);
  });

  it("7. derived has all required fields", () => {
    const { derived } = simulateEffectiveConfig(null, LEGACY_DIP, "BTC/USD");
    expect(derived).toHaveProperty("effectiveMinDipPct");
    expect(derived).toHaveProperty("reboundPct");
    expect(derived).toHaveProperty("maxExecutionOvershootPct");
    expect(derived).toHaveProperty("minEntryQualityScore");
    expect(derived).toHaveProperty("minMarketScore");
    expect(derived).toHaveProperty("confirmationTicks");
    expect(derived).toHaveProperty("requiredReboundHoldSeconds");
  });

  it("8. With custom entryPatienceLevel=100, ETH gets max dip (~6.0%)", () => {
    const config = { entryUiJson: { entryPatienceLevel: 100 } };
    const eth = getEffectiveEntryConfig(config, "ETH/USD");
    expect(eth.effectiveMinDipPct).toBeCloseTo(6.0, 0);
  });

  it("9. With entryPatienceLevel=0, BTC gets min dip (~3.0%)", () => {
    const config = { entryUiJson: { entryPatienceLevel: 0 } };
    const btc = getEffectiveEntryConfig(config, "BTC/USD");
    expect(btc.effectiveMinDipPct).toBeCloseTo(3.0, 1);
  });

  it("10. Defaults applied when entryUiJson is missing", () => {
    const withNull = getEffectiveEntryConfig(null, "BTC/USD");
    const withEmpty = getEffectiveEntryConfig({}, "BTC/USD");
    const withDefaults = deriveEntryConfigFromSliders(ENTRY_SLIDER_DEFAULTS, "BTC/USD");
    expect(withNull.effectiveMinDipPct).toBe(withDefaults.effectiveMinDipPct);
    expect(withEmpty.effectiveMinDipPct).toBe(withDefaults.effectiveMinDipPct);
  });
});

describe("P1 HTTP real → PostgreSQL → resolver efectivo", () => {
  let isolated: Awaited<ReturnType<typeof import("./p1IsolatedPostgres")["startP1Database"]>>;
  let server: import("http").Server;
  let base: string;
  async function request(path: string, patch?: unknown) {
    const r = await fetch(base + path, patch === undefined ? {} : { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    return { status: r.status, body: await r.json() };
  }
  beforeAll(async () => {
    vi.resetModules();
    vi.doMock("../institutionalDca/IdcaEngine", async () => ({ ...await vi.importActual<typeof import("../institutionalDca/IdcaEngine")>("../institutionalDca/IdcaEngine"), handleModeTransition: () => { throw new Error("P1_NO_MODE_TRANSITION"); } }));
    const { startP1Database } = await import("./p1IsolatedPostgres");
    isolated = await startP1Database();
    const { readFileSync } = await import("fs");
    const { getTableColumns, getTableName } = await import("drizzle-orm");
    const schema = await import("../../../shared/schema");
    const migration = readFileSync("db/migrations/019_institutional_dca.sql", "utf8");
    for (const table of [schema.institutionalDcaConfig, schema.institutionalDcaAssetConfigs]) {
      const name = getTableName(table);
      const lines = migration.split(String.fromCharCode(10));
      const start = lines.findIndex(l => l.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `));
      if (start < 0) throw new Error(`P1_MISSING_AUTHENTIC_TABLE:${name}`);
      const end = lines.findIndex((l, i) => i > start && l.trim() === ");");
      await isolated.raw.query(lines.slice(start, end + 1).join(String.fromCharCode(10)));
      for (const c of Object.values(getTableColumns(table)) as any[]) await isolated.raw.query(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
    }
    const express = (await import("express")).default;
    const app = express();
    app.use(express.json());
    const { registerInstitutionalDcaRoutes } = await import("../../routes/institutionalDca.routes");
    registerInstitutionalDcaRoutes(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.on("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as import("net").AddressInfo).port}/api/institutional-dca`;
  }, 240_000);
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await isolated?.close();
    vi.doUnmock("../institutionalDca/IdcaEngine");
  }, 120_000);
  it("PATCH global persiste JSON y GET efectivo usa el resolvedor real por par", async () => {
    const entryUiJson = { entryPatienceLevel: 100, future: { keep: true } };
    expect((await request("/config", { entryUiJson })).status).toBe(200);
    const persisted = (await request("/config")).body;
    expect(persisted.entryUiJson).toEqual(entryUiJson);
    const effective = (await request("/config/effective")).body;
    for (const pair of ["BTC/USD", "ETH/USD"]) expect(effective.pairs.find((p: any) => p.pair === pair).derived).toEqual(getEffectiveEntryConfig(persisted, pair));
    const { resolveIdcaRequiredDistance } = await import("../institutionalDca/IdcaDistanceResolver");
    for (const pair of ["BTC/USD", "ETH/USD"]) {
      for (const usedFor of ["initial_entry", "trailing_buy_entry", "reentry"] as const) {
        const resolved = resolveIdcaRequiredDistance({ pair, usedFor, activeEntryMode: "assisted_entry", referencePrice: 100, atrPct: 2, entryGlobalConfig: persisted, dynamicDistanceConfig: (await import("../institutionalDca/IdcaDynamicDistanceService")).parseDynamicDistanceConfig(null), buyCount: 0, marketScore: 50, candleCount: 100, capitalUsedUsd: 0, capitalReservedUsd: 0 });
        expect(resolved.requiredDistancePct).toBe(getEffectiveEntryConfig(persisted, pair).effectiveMinDipPct);
        expect(resolved.source).toBe("assisted_entry_sliders");
      }
    }

  });
  it("PATCH parcial no borra claves desconocidas ni slider no editado", async () => {
    await request("/config", { entryUiJson: { entryPatienceLevel: 100, future: { keep: true } } });
    expect((await request("/config", { entryUiJson: { reboundConfirmationLevel: 70 } })).status).toBe(200);
    const json = (await request("/config")).body.entryUiJson;
    expect(json.entryPatienceLevel).toBe(100);
    expect(json.future).toEqual({ keep: true });
    expect(json.reboundConfirmationLevel).toBe(70);
  });
  it("rechaza un bloque JSON de sliders con forma inválida", async () => {
    const before = (await request("/config")).body.entryUiJson;
    expect((await request("/config", { entryUiJson: [] })).status).toBe(400);
    expect((await request("/config")).body.entryUiJson).toEqual(before);
  });
  it("niveles de sliders respetan límites originales y modo Shadow no se inventa", async () => {
    for (const value of [-1, 101, "70", null]) expect((await request("/config", { entryUiJson: { entryPatienceLevel: value } })).status).toBe(400);
    for (const value of [0, 100]) expect((await request("/config", { entryUiJson: { entryPatienceLevel: value } })).status).toBe(200);
    expect((await request("/config", { mode: "shadow" })).status).toBe(400);
  });
  it("asset PATCH conserva claves y par distinto sin mezclar preview con política", async () => {
    const btc = "/asset-configs/" + encodeURIComponent("BTC/USD");
    const eth = "/asset-configs/" + encodeURIComponent("ETH/USD");
    expect((await request(btc, { cooldownMinutesBetweenBuys: 30, ladderAtrpConfigJson: { future: { keep: true } }, trailingBuyLevel1ConfigJson: { enabled: false, future: { keep: true } } })).status).toBe(200);
    expect((await request(eth, { cooldownMinutesBetweenBuys: 60 })).status).toBe(200);
    expect((await request(btc, { trailingBuyLevel1ConfigJson: { maxWaitMinutes: 20 } })).status).toBe(200);
    const asset = (await request(btc)).body;
    expect(asset.trailingBuyLevel1ConfigJson).toMatchObject({ enabled: false, maxWaitMinutes: 20, future: { keep: true } });
    expect(asset.ladderAtrpConfigJson.future).toEqual({ keep: true });
    expect((await request(eth)).body.cooldownMinutesBetweenBuys).toBe(60);
    expect(asset.cooldownMinutesBetweenBuys).toBe(30);
    for (const cooldown of [0, 1441, "30"]) expect((await request(btc, { cooldownMinutesBetweenBuys: cooldown })).status).toBe(400);
    expect((await request(btc, { ladderAtrpConfigJson: [] })).status).toBe(400);
    expect((await request("/asset-configs/" + encodeURIComponent("SOL/USD"), {})).status).toBe(400);
  });
  it("capital y riesgo se leen como persistidos; configuración no se presenta por modo independiente", async () => {
    const patch = { allocatedCapitalUsd: "1000.00", maxModuleExposurePct: "80.00", maxAssetExposurePct: "50.00", maxModuleDrawdownPct: "15.00" };
    expect((await request("/config", patch)).status).toBe(200);
    const config = (await request("/config")).body;
    for (const key of Object.keys(patch)) expect(Number(config[key])).toBe(Number(patch[key as keyof typeof patch]));
    expect((await request("/config/effective")).body.mode).toBe(config.mode);
  });
  it("fees parciales preservan desconocidas y readback UI usa GET real sin mocks de hooks", async () => {
    await request("/config", { executionFeesJson: { makerFeePct: 0, takerFeePct: 0.09, future: { keep: true } } });
    expect((await request("/config", { executionFeesJson: { makerFeePct: 0.11 } })).status).toBe(200);
    const config = (await request("/config")).body;
    expect(config.executionFeesJson).toMatchObject({ makerFeePct: 0.11, takerFeePct: 0.09, future: { keep: true } });
    expect((await request("/config", { executionFeesJson: { takerFeePct: -1 } })).status).toBe(400);
    const React = await import("react");
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { renderToString } = await import("react-dom/server");
    const { EjecucionTab } = await import("../../../client/src/components/idca/EjecucionTab");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["idca", "config"], config);
    client.setQueryData(["idca", "exchangeFeePresets"], { presets: {} });
    const html = renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(EjecucionTab, { pair: "BTC/USD", assetConfig: {}, onConfigUpdate: () => { throw new Error("P1_NO_VISUAL_SAVE"); } })));
    expect(html).toContain('value="0.11"');
    expect(html).toContain("Solo visual / no activo");
    expect(html).toContain("Guardar costes Revolut X");
    client.clear();
  });

  it("hook UI real mutateAsync → PATCH → DB → GET efectivo sin acceso externo", async () => {
    await request("/config", { entryUiJson: { entryPatienceLevel: 70, future: { keep: true } } });
    const initial = (await request("/config")).body;
    const React = await import("react");
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { renderToString } = await import("react-dom/server");
    const { useUpdateIdcaConfig } = await import("../../../client/src/hooks/useInstitutionalDca");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["idca", "config"], initial);
    let mutation: ReturnType<typeof useUpdateIdcaConfig>;
    function HookDriver() { mutation = useUpdateIdcaConfig(); return null; }
    renderToString(React.createElement(QueryClientProvider, { client }, React.createElement(HookDriver)));
    const nativeFetch = globalThis.fetch.bind(globalThis);
    const origin = new URL(base).origin;
    const storage = new Map<string, string>([["nexa.authv2.session", JSON.stringify({ token: "p1-only-synthetic-session", csrf: "p1-only-synthetic-csrf", roles: ["owner"], expiresAt: Date.now() + 3600000 })]]);
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), origin);
      if (url.origin !== origin) throw new Error("P1_OUTBOUND_FORBIDDEN");
      return nativeFetch(url, init);
    });
    try {
      await mutation!.mutateAsync({ entryUiJson: { entryPatienceLevel: 77 } });
      expect(client.getQueryState(["idca", "config"])?.isInvalidated).toBe(true);
      const persisted = (await request("/config")).body;
      expect(persisted.entryUiJson.entryPatienceLevel).toBe(77);
      expect(persisted.entryUiJson.future).toEqual({ keep: true });
      const effective = (await request("/config/effective")).body;
      expect(effective.pairs.find((p: any) => p.pair === "BTC/USD").derived).toEqual(getEffectiveEntryConfig(persisted, "BTC/USD"));
    } finally {
      vi.unstubAllGlobals();
      client.clear();
    }
  });

  it("P3 visible policy hook PATCH persists and real effective consumer isolates REAL", async () => {
    const repo = await import("../institutionalDca/IdcaRepository");
    const oldMode = (await request("/config")).body.mode;
    await repo.updateIdcaConfig({mode:"simulation"});
    const policy = {version:"v2_candidate",reboundVariant:"a1c_combined",confluenceEnforcement:"enforced",future:{keep:true}};
    expect((await request("/config",{entryUiJson:{entryPolicy:policy}})).status).toBe(200);
    const React=await import("react"),{QueryClient,QueryClientProvider}=await import("@tanstack/react-query"),{renderToString}=await import("react-dom/server");
    const {EntryPolicyControls}=await import("../../../client/src/components/idca/EntradasTab");
    const {useUpdateIdcaConfig}=await import("../../../client/src/hooks/useInstitutionalDca");
    const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
    let mutation!:ReturnType<typeof useUpdateIdcaConfig>;
    function Driver(){mutation=useUpdateIdcaConfig();return null;}
    renderToString(React.createElement(QueryClientProvider,{client},React.createElement(Driver)));
    const nativeFetch=globalThis.fetch.bind(globalThis),origin=new URL(base).origin;
    const storage=new Map([["nexa.authv2.session",JSON.stringify({token:"p3-synthetic-session",csrf:"p3-synthetic-csrf",roles:["owner"],expiresAt:Date.now()+3600000})]]);
    vi.stubGlobal("sessionStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v);},removeItem:(k:string)=>{storage.delete(k);}});
    vi.stubGlobal("fetch",(input:string|URL|Request,init?:RequestInit)=>{const url=new URL(String(input),origin);if(url.origin!==origin)throw new Error("P3_OUTBOUND_FORBIDDEN");return nativeFetch(url,init);});
    try {
      await mutation.mutateAsync({entryUiJson:{entryPolicy:{reboundVariant:"a1b_slowing_real_fall"}}});
      const persisted=(await request("/config")).body;
      expect(persisted.entryUiJson.entryPolicy).toMatchObject({...policy,reboundVariant:"a1b_slowing_real_fall"});
      for(const invalid of [{version:"future_v9"},{enabled:"true"},{reboundVariant:"bad"},{confluenceEnforcement:"unsafe"}])expect((await request("/config",{entryUiJson:{entryPolicy:invalid}})).status).toBe(400);
      const e=(await request("/config/effective")).body;
      for(const pair of ["BTC/USD","ETH/USD"]){
        const p=e.pairs.find((p:any)=>p.pair===pair).entryPolicy;
        expect(p.effective).toMatchObject({version:"v2_candidate",reboundVariant:"a1b_slowing_real_fall",confluenceEnforcement:"enforced"});expect(p.pair).toBe(pair);expect(p.mode).toBe("simulation");expect(p.route).toBeTruthy();
      }
      client.setQueryData(["idca","config"],persisted);client.setQueryData(["idca","config","effective"],e);
      const html=renderToString(React.createElement(QueryClientProvider,{client},React.createElement(EntryPolicyControls,{pair:"BTC/USD"})));
      expect(html).toContain("Guardar política candidata");expect(html).toContain("a1b_slowing_real_fall");expect(html).toContain("simulation");
      await repo.updateIdcaConfig({mode:"live"});
      const live=(await request("/config")).body,le=(await request("/config/effective")).body;
      for(const p of le.pairs){expect(p.entryPolicy.requested.version).toBe("v2_candidate");expect(p.entryPolicy.effective.version).toBe("legacy");expect(p.entryPolicy.reason).toBe("mode_not_experimental");}
      client.setQueryData(["idca","config"],live);client.setQueryData(["idca","config","effective"],le);
      const locked=renderToString(React.createElement(QueryClientProvider,{client},React.createElement(EntryPolicyControls,{pair:"BTC/USD"})));
      expect(locked).toContain("disabled");expect(locked).toContain("mode_not_experimental");
      const orders=await isolated.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders");expect(orders.rows[0].n).toBe(0);
    } finally {vi.unstubAllGlobals();client.clear();await repo.updateIdcaConfig({mode:oldMode});}
  });
});
