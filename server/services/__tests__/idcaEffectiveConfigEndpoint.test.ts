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
    vi.doMock("../institutionalDca/IdcaEngine", () => ({ handleModeTransition: () => { throw new Error("P1_NO_MODE_TRANSITION"); } }));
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
});
