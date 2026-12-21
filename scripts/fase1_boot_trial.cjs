// FASE 1 — arranque real del candidato fuera del VPS sobre PG16.11 migrado.
// Orden 7875636547. Entorno 100% sintético: sin credenciales reales, sin
// exchange real, ORION_NOTIFICATIONS=0, sin pairing state. Fail-closed:
// cualquier assertion fallida propaga → exit != 0.
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const assert = require("assert/strict");
const { spawn } = require("child_process");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
let EP = null;
const loadEP = () => (EP ||= (() => { const m = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js")); return m.default || m; })());
let _Client = null;
const Client = new Proxy(function () {}, { construct: (t, a) => new (_Client ||= (() => { try { return require("pg").Client; } catch { return require(path.join(PG16_MODULES, "pg")).Client; } })())(...a) });
const EmbeddedPostgres = new Proxy(function () {}, { construct: (t, a) => new (loadEP())(...a) });
// FASE1_EXTERNAL_DATABASE_URL: usa PG externa (gate OS-level CI) en vez de
// embedded; FASE1_NO_NETBLOCK=1: sin preload — la frontera es iptables/ip6tables
// a nivel OS (gate §9). Ambos defaults preservan el comportamiento local.
const EXTERNAL_DSN = process.env.FASE1_EXTERNAL_DATABASE_URL || null;
const NO_NETBLOCK = process.env.FASE1_NO_NETBLOCK === "1";

const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_boot_trial.json");
const APPLOG = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/fase1_boot_app.log");

const INJECT_FAIL = process.argv.includes("--inject-fail");
const shaHex = s => crypto.createHash("sha256").update(s).digest("hex");
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const mid = f => path.basename(f).replace(/\.sql$/, "");
const PENDING = [
  "db/migrations/095_nexa_auth_v2.sql",
  "db/migrations/096_nexa_idempotency.sql",
  "db/migrations/098_idca_cycle_trace.sql",
  "db/candidate-migrations/099_idca_accounting_adjustments.sql",
  "db/candidate-migrations/100_idca_writer_provenance.sql",
  "db/candidate-migrations/101_idca_adjustment_superseded.sql",
  "db/candidate-migrations/102_idca_order_money_scale.sql",
  "db/candidate-migrations/103_legacy_fill_ledger.sql",
  "migrations/add_orion_notifications.sql",
  "db/migrations/097_orion_notification_domain_outbox.sql",
  "db/migrations/104_orion_domain_events_claim.sql",
];
const PATRIMONIAL = ["institutional_dca_cycles", "institutional_dca_orders", "grid_range_versions",
  "grid_isolated_cycles", "order_intents", "fisco_operations", "portfolio_holdings",
  "portfolio_reservations", "strategy_capital_reservations", "trade_fills"];

const report = { started: new Date().toISOString(), steps: [], failures: [] };
const step = (n, d) => { report.steps.push({ name: n, ...d }); console.log("STEP", n, JSON.stringify(d).slice(0, 500)); };
const fail = (n, e) => { report.failures.push({ name: n, error: String(e && e.message || e).slice(0, 400) }); console.error("FAIL", n, e.message); };

const dec = v => {
  if (typeof v !== "string" || !/^-?\d+(\.\d+)?$/.test(v)) return v;
  const n = v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return n === "-0" ? "0" : n;
};
const norm = v => (typeof v === "string" ? dec(v) : v);

async function startPG(tag, port) {
  if (EXTERNAL_DSN) {
    const c = new Client({ connectionString: EXTERNAL_DSN });
    c.on("error", () => {});
    await c.connect();
    return { pg: null, c, dir: null, port: new URL(EXTERNAL_DSN).port || 5432 };
  }
  const dir = path.join(os.tmpdir(), `fase1boot-${tag}-${process.pid}`);
  const pg = new EmbeddedPostgres({ databaseDir: dir, port, user: "fase1", password: "fase1", persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: "127.0.0.1", port, user: "fase1", password: "fase1", database: "postgres" });
  c.on("error", () => {});
  await c.connect();
  return { pg, c, dir, port };
}

async function main() {
  const port = 38400 + (process.pid % 200);
  const I1 = await startPG("boot", port);
  const c = I1.c;
  const q = async s => (await c.query(s)).rows;
  const cols = async t => (await q(`SELECT column_name c FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}'`)).map(r => r.c);
  let app = null;
  try {
    // ===== 1. Esquema real + sufijo completo =====
    await c.query("SET client_min_messages=warning");
    await c.query(fs.readFileSync(SCHEMA, "utf8"));
    await c.query("SET search_path TO public, pg_catalog");
    assert.equal((await q("SHOW server_version"))[0].server_version.split(" ")[0], "16.11", "PG 16.11 required");
    for (const f of PENDING) {
      await c.query("BEGIN");
      try {
        await c.query(fs.readFileSync(f, "utf8"));
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), sha(f)]);
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK"); throw new Error(`migration ${mid(f)} failed: ${e.message}`); }
    }
    step("migrated", { count: PENDING.length });

    // ===== 2. Fixtures del estado real protegido =====
    const colsCache = {}; for (const t of PATRIMONIAL) colsCache[t] = await cols(t);
    const ins = async (t, row) => {
      const ks = Object.keys(row).filter(k => colsCache[t].includes(k));
      assert.ok(ks.length > 0, `no insertable columns for ${t}`);
      await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, ks.map(k => row[k]));
    };
    await ins("institutional_dca_cycles", { id: 9001, pair: "ETH/USD", status: "paused", mode: "live", strategy: "institutional_dca_v1",
      anchor_price: 2000, avg_entry_price: 2050, total_quantity: 0.5, capital_used_usd: 1025, buy_count: 3,
      exchange: "revolutx", created_at: new Date("2026-11-01"), updated_at: new Date() });
    for (const [i, px, qy] of [[1, 2100, 0.2], [2, 2050, 0.2], [3, 2000, 0.1]]) {
      await ins("institutional_dca_orders", { cycle_id: 9001, pair: "ETH/USD", mode: "live", order_type: "safety_buy", side: "buy",
        buy_index: i, price: px, quantity: qy, gross_value_usd: px * qy, fees_usd: 0.5, net_value_usd: px * qy - 0.5,
        execution_status: "filled", executed_quantity: qy, executed_usd: px * qy, avg_fill_price: px, executed_at: new Date("2026-11-0" + (i + 1)) });
      await ins("trade_fills", { txid: "fase1-fill-" + i, order_id: "fase1-order-" + i, pair: "ETH/USD", type: "buy",
        price: px, amount: qy, cost: px * qy, fee: 0.5, matched: true, exchange: "revolutx", executed_at: new Date("2026-11-0" + (i + 1)) });
    }
    for (const n of [1, 2]) {
      const rv = "cccccccc-0000-4000-8000-00000000000" + n, gc = "aaaaaaaa-0000-4000-8000-00000000000" + n;
      await ins("grid_range_versions", { id: rv, pair: "BTC/USD", version_number: 1, status: "active", mid_price: 95000, upper_price: 100000,
        lower_price: 90000, band_upper: 100000, band_middle: 95000, band_lower: 90000, band_width_pct: 10, atr_pct: 2.5, regime: "range",
        levels_count: 10, geometric_ratio: 1.05, capital_budget_usd: 5000, capital_per_level_usd: 500, net_profit_target_pct: 1.0, created_at: new Date("2026-12-01") });
      await ins("grid_isolated_cycles", { id: gc, range_version_id: rv, pair: "BTC/USD", status: "buy_filled", cycle_number: n,
        quantity: 0.001, buy_price: 95000, buy_filled_at: new Date("2026-12-01"), created_at: new Date("2026-12-01") });
    }
    // Caso ficticio representativo de la deuda real (orden 7927160395 §3):
    // ciclo CERRADO con final_sell execution_status='pending' sin
    // venue_order_id persistido + intent pending sin vínculo inequívoco.
    // El harness exige que arranque+recovery+reconciliadores NO reemitan,
    // adopten, reclasifiquen ni muten estas filas (patrimonial_diffs=0).
    await ins("institutional_dca_cycles", { id: 9002, pair: "ETH/USD", status: "closed", mode: "live", strategy: "institutional_dca_v1",
      anchor_price: 3000, avg_entry_price: 3050, total_quantity: 0.4, capital_used_usd: 1220, buy_count: 2,
      exchange: "revolutx", created_at: new Date("2026-10-01"), updated_at: new Date("2026-12-19") });
    await ins("institutional_dca_orders", { cycle_id: 9002, pair: "ETH/USD", mode: "live", order_type: "final_sell", side: "sell",
      buy_index: 0, price: 3100, quantity: 0.35, gross_value_usd: 1085, fees_usd: 0.5, net_value_usd: 1084.5,
      execution_status: "pending", created_at: new Date("2026-12-19") });
    await ins("order_intents", { client_order_id: "fase1-synth-unconfirmed", pair: "TON/USD", side: "buy", status: "pending",
      exchange: "revolutx", volume: 96.0, price: 5.2, reason: "synthetic_unconfirmed_no_venue_link",
      created_at: new Date("2026-12-19"), updated_at: new Date("2026-12-19") });
    const intents = [["accepted","sell","SOL/USD"],["pending","buy","SOL/USD"],["pending","sell","TON/USD"],["pending","buy","BTC/USD"],["pending","sell","XRP/USD"],["pending","buy","ETH/USD"],["pending","sell","BTC/USD"]];
    for (const [i, it] of intents.entries())
      await ins("order_intents", { client_order_id: "fase1-synth-" + i, pair: it[2], side: it[1], status: it[0], exchange: "kraken",
        volume: 1.5, price: 100, reason: "synthetic_fase1", created_at: new Date("2026-03-10"), updated_at: new Date("2026-03-10") });
    for (const [asset, qty, cb] of [["ETH", 0.5, 1400], ["BTC", 0.02, 2000], ["TON", 0.65, 5]])
      await ins("portfolio_holdings", { asset, exchange: "revolutx", quantity: qty, cost_basis_usd: cb, current_value_usd: cb });
    await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-fisco-1", op_type: "buy", asset: "BTC", amount: 0.01, price_eur: 50000, total_eur: 500, executed_at: new Date("2026-06-01") });
    await ins("fisco_operations", { exchange: "revolutx", external_id: "fase1-fisco-2", op_type: "sell", asset: "ETH", amount: 0.5, price_eur: 1800, total_eur: 900, executed_at: new Date("2026-07-01") });
    await ins("portfolio_reservations", { reservation_id: "fase1-res-1", idempotency_key: "fase1-idem-1", mode: "IDCA", exchange: "revolutx", asset: "USDC", amount_usd: 500, status: "CONFIRMED" });
    await ins("strategy_capital_reservations", { id: "fase1-stratres-1", strategy_type: "grid_isolated", pair: "BTC/USD", reserved_usd: 5000, available_usd: 5000, reason: "grid_range_v1" });
    step("fixtures", { patrimonial_tables: PATRIMONIAL.length });

    // ===== 3. Snapshot pre-boot (patrimonial + conteos globales) =====
    const snapshot = async () => {
      const out = {};
      for (const t of PATRIMONIAL) {
        const pk = (await q(`SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid='${t}'::regclass AND i.indisprimary LIMIT 1`))[0]?.c || "1";
        out[t] = await q(`SELECT * FROM ${t} ORDER BY ${pk}`);
      }
      return out;
    };
    const allCounts = async () => Object.fromEntries(
      await Promise.all((await q("SELECT table_name t FROM information_schema.tables WHERE table_schema='public'")).map(async r =>
        [r.t, (await q(`SELECT count(*)::int n FROM "${r.t}"`))[0].n])));
    const pre = await snapshot();
    const preCounts = await allCounts();
    step("snapshot_pre_boot", { patrimonial_rows: Object.values(pre).reduce((a, r) => a + r.length, 0) });

    // ===== 3b. Identidad ficticia authV2 (device + session roles=["*"]) =====
    // authV2 exige bearer de 64 hex chars (getSessionByToken regex)
    const FAKE_TOKEN = crypto.randomBytes(32).toString("hex");
    await c.query(`INSERT INTO nexa_auth_devices (device_id, public_key_spki_b64, roles, paired_at)
                   VALUES ($1,$2,$3::jsonb, now()) ON CONFLICT (device_id) DO NOTHING`,
      ["fase1-fictitious-device", Buffer.from(crypto.randomBytes(32)).toString("base64"), JSON.stringify(["*"])]);
    await c.query(`INSERT INTO nexa_auth_sessions (token_hash, device_id, roles, csrf_hash, created_at, expires_at, revoked_at)
                   VALUES ($1,$2,$3::jsonb,$4, now(), now() + interval '1 hour', NULL)`,
      [shaHex(FAKE_TOKEN), "fase1-fictitious-device", JSON.stringify(["*"]), shaHex("fase1-csrf")]);
    step("fictitious_identity", { device: "fase1-fictitious-device", roles: ["*"] });
    if (INJECT_FAIL) throw new Error("INJECTED_FAIL — harness must abort with non-zero exit");

    // ===== 4. Arranque real del candidato (env sintético allowlist) =====
    const appPort = 38500 + (process.pid % 200);
    const appLog = fs.createWriteStream(APPLOG);
    const NETBLOCK = path.resolve("scripts/fase1_netblock.cjs");
    const NBFILE = path.join(os.tmpdir(), `fase1-netblock-${process.pid}.log`);
    try { fs.unlinkSync(NBFILE); } catch {}
    // Prueba negativa: el preload DEBE bloquear+contar un intento saliente.
    // En modo FASE1_NO_NETBLOCK (gate OS-level) la frontera la impone
    // iptables/ip6tables fuera del proceso — las sondas viven en el workflow.
    if (!NO_NETBLOCK) {
      const probe = require("child_process").spawnSync(process.execPath,
        ["-e", `require("net").connect({host:"1.1.1.1",port:443}).on("error",e=>{console.log("v4:"+e.code)});require("net").connect({host:"2606:4700:4700::1111",port:443}).on("error",e=>{console.log("v6:"+e.code)});require("dns").lookup("example.com",e=>console.log("dns:"+e.code))`],
        { env: { ...process.env, NODE_OPTIONS: `--require ${NETBLOCK}`, FASE1_NETBLOCK_FILE: NBFILE }, encoding: "utf8", timeout: 20000 });
      const probeBlocked = (fs.existsSync(NBFILE) ? fs.readFileSync(NBFILE, "utf8").trim().split("\n").length : 0);
      step("netblock_negative_probe", { output: probe.stdout.trim(), blocked_count: probeBlocked });
      assert.equal(probeBlocked, 3, "netblock must block+count the outbound probe (IPv4+IPv6+DNS)");
      fs.unlinkSync(NBFILE); // contador limpio para la app
    } else {
      step("netblock_negative_probe", { mode: "os_level_gate", note: "preload desactivado — frontera iptables/ip6tables verificada por sondas del workflow antes del arranque" });
    }
    // Allowlist explícita: NO heredar process.env (cero secretos del host en la app).
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot || process.env.SYSTEMROOT,
      COMSPEC: process.env.ComSpec || process.env.COMSPEC,
      TEMP: process.env.TEMP, TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME || process.env.USERPROFILE,
      DATABASE_URL: EXTERNAL_DSN || `postgres://fase1:fase1@127.0.0.1:${port}/postgres`,
      PORT: String(appPort), HOST: "127.0.0.1",
      NODE_ENV: "development",
      ORION_NOTIFICATIONS: "0",
      NXV2_GATEWAY_AUTHORITY_ORIGIN: "",
      SESSION_SECRET: "fase1-synthetic-session-secret",
      TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "",
      // Aislamiento real deny-by-default (preload, no regex); en modo
      // FASE1_NO_NETBLOCK la frontera efectiva es iptables a nivel OS.
      ...(NO_NETBLOCK ? {} : { NODE_OPTIONS: `--require ${NETBLOCK}`, FASE1_NETBLOCK_FILE: NBFILE }),
    };
    app = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "server/index.ts"],
      { env, cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
    const appOut = [];
    app.stdout.on("data", d => { appOut.push(d); appLog.write(d); });
    app.stderr.on("data", d => { appOut.push(d); appLog.write(d); });
    let appExit = null;
    app.on("exit", (code) => { appExit = code; });

    // health polling (hasta 180s: tsx + vite compilan en el primer arranque)
    const base = `http://127.0.0.1:${appPort}`;
    let healthy = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      if (appExit !== null) break;
      try {
        const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
        if (r.ok) { healthy = true; break; }
      } catch { /* not up yet */ }
      await new Promise(r => setTimeout(r, 2000));
    }
    step("boot", { healthy, elapsed_s: Math.round((Date.now() - t0) / 1000), app_exit: appExit });
    assert.equal(healthy, true, `app did not reach /api/health (exit=${appExit}) — see ${APPLOG}`);

    // ===== 5. Contratos GET (solo lectura) =====
    const GETS = [
      "/api/health",
      "/api/institutional-dca/cycles/active", "/api/institutional-dca/cycles",
      "/api/institutional-dca/config/effective", "/api/institutional-dca/summary",
      "/api/spot/status", "/api/spot/positions", "/api/spot/intents", "/api/spot/real-readiness",
      "/api/grid-isolated/status", "/api/grid-isolated/cycles", "/api/grid-isolated/config",
      "/api/fisco/summary", "/api/fisco/operations",
      "/api/open-positions", "/api/balances/all",
    ];
    const contract = [];
    for (const p of GETS) {
      try {
        const r = await fetch(base + p, { signal: AbortSignal.timeout(15000) });
        const body = await r.text();
        contract.push({ path: p, status: r.status, bytes: body.length, sha16: crypto.createHash("sha256").update(body).digest("hex").slice(0, 16) });
      } catch (e) {
        contract.push({ path: p, status: "ERR", error: String(e.message).slice(0, 120) });
      }
    }
    step("get_contract", contract);

    // ===== 5b. Contratos GET AUTENTICADOS (identidad ficticia roles=*) =====
    // Exigencia: 200 + JSON válido + schema/valores esperados por ruta.
    const getJson = async (p, headers) => {
      for (let i = 0; i < 2; i++) {
        try {
          const r = await fetch(base + p, { headers, signal: AbortSignal.timeout(15000) });
          const body = await r.text();
          return { status: r.status, body };
        } catch (e) { if (i === 1) return { status: "ERR", error: String(e.message).slice(0, 100) }; }
      }
    };
    const arrOf = v => Array.isArray(v) ? v : (v && Array.isArray(v.cycles) ? v.cycles : Array.isArray(v.items) ? v.items : []);
    // Sin sesión primero (las rutas de módulos deben 401 antes de llegar a handlers)
    const UNAUTH_EXPECT_401 = ["/api/institutional-dca/cycles", "/api/spot/status", "/api/grid-isolated/status", "/api/fisco/summary", "/api/open-positions"];
    for (const p of UNAUTH_EXPECT_401) {
      const r = await getJson(p, {});
      assert.equal(r.status, 401, `unauthenticated ${p} must return 401, got ${r.status}`);
    }
    step("unauth_401_asserted", UNAUTH_EXPECT_401.length);

    // Contrato estricto por ruta: campos y valores concretos del contrato real,
    // no solo "es objeto" (contraauditoría 7911509325).
    const AUTH_CONTRACT = [
      { path: "/api/health", check: b => { const j = JSON.parse(b); return j.status === "ok" && Number.isFinite(j.uptime); } },
      { path: "/api/institutional-dca/cycles", check: b => { const j = JSON.parse(b); const c = arrOf(j); return c.some(x => x.id === 9001 && x.status === "paused" && x.mode === "live"); } },
      { path: "/api/institutional-dca/summary", check: b => { const j = JSON.parse(b); return typeof j.schedulerMode === "string" && Array.isArray(j.cycles) && Number.isFinite(j.liveCyclesCount); } },
      { path: "/api/spot/status", check: b => { const j = JSON.parse(b); return typeof j.policyVersion === "string" && typeof j.executionMode === "string" && Number.isFinite(j.activeIntents); } },
      { path: "/api/spot/positions", check: b => { const j = JSON.parse(b); return Array.isArray(j.positions) && j.count === j.positions.length; } },
      { path: "/api/grid-isolated/status", check: b => { const j = JSON.parse(b); return typeof j.runtimeLoaded === "boolean" && typeof j.statusSource === "string" && typeof j.configLoaded === "boolean"; } },
      { path: "/api/grid-isolated/cycles", check: b => { const j = JSON.parse(b); const c = arrOf(j); return c.filter(x => x.status === "buy_filled").length === 2; } },
      { path: "/api/fisco/summary", check: b => { const j = JSON.parse(b); return (j.usd_eur_rate === null || Number.isFinite(j.usd_eur_rate)) && Array.isArray(j.years) && j.years.every(y => Number.isFinite(y.year) && Array.isArray(y.assets)); } },
      { path: "/api/open-positions", check: b => { const j = JSON.parse(b); return Array.isArray(j); } },
    ];
    const authContract = [];
    for (const { path: p, check } of AUTH_CONTRACT) {
      const r = await getJson(p, { Authorization: `Bearer ${FAKE_TOKEN}` });
      let valid = false;
      if (r.status === 200) { try { valid = check(r.body) === true; } catch { valid = false; } }
      authContract.push({ path: p, status: r.status, schema_ok: valid });
    }
    step("get_contract_auth", authContract);
    for (const c of authContract)
      assert.ok(c.status === 200 && c.schema_ok, `authenticated contract ${c.path}: status=${c.status} schema_ok=${c.schema_ok}`);
    // F1-regresión: el proceso DEBE seguir vivo tras grid/cycles — lectura
    // repetida + concurrente y health posterior; muerte => FAIL del harness.
    await new Promise(r => setTimeout(r, 1500));
    const r1 = await getJson("/api/grid-isolated/cycles", { Authorization: `Bearer ${FAKE_TOKEN}` });
    const r2p = getJson("/api/grid-isolated/levels", { Authorization: `Bearer ${FAKE_TOKEN}` });
    const r3p = getJson("/api/grid-isolated/cycles", { Authorization: `Bearer ${FAKE_TOKEN}` });
    const [r2, r3] = await Promise.all([r2p, r3p]);
    await new Promise(r => setTimeout(r, 1500));
    const aliveProbe = await getJson("/api/health", {}).catch(() => ({ status: "ERR" }));
    step("app_survival_after_grid_cycles", {
      repeat_cycles: r1.status, conc_levels: r2.status, conc_cycles: r3.status,
      process_alive: app.exitCode === null, health_probe: aliveProbe.status,
    });
    assert.equal(app.exitCode, null, "app process must be alive after grid/cycles (F1 regression)");
    // Status asserts exigidos en lecturas repetidas y concurrentes (no solo alive):
    assert.equal(r1.status, 200, `repeated grid/cycles read must be 200, got ${r1.status}`);
    assert.equal(r2.status, 200, `concurrent grid/levels read must be 200, got ${r2.status}`);
    assert.equal(r3.status, 200, `concurrent grid/cycles read must be 200, got ${r3.status}`);
    assert.equal(aliveProbe.status, 200, "health must still respond after grid/cycles + concurrent reads");

    // ===== 6. Post-verificación: patrimonio intacto =====
    const post = await snapshot();
    const diffs = [];
    for (const t of PATRIMONIAL) {
      const ks = Object.keys(pre[t][0] || {});
      const proj = rows => rows.map(r => { const o = {}; for (const k of ks) o[k] = norm(r[k]); return o; });
      if (JSON.stringify(proj(pre[t])) !== JSON.stringify(proj(post[t]))) diffs.push(t);
    }
    // ciclo paused-live: no reactivado, no adoptado
    const cyc = post.institutional_dca_cycles.find(r => r.id === 9001);
    assert.equal(cyc && cyc.status, "paused", "paused live cycle must remain paused after boot");
    assert.equal(cyc.mode, "live", "cycle mode must remain live");
    // caso ficticio representativo: ciclo cerrado sigue cerrado, final_sell
    // pending NO reclasificado ni adoptado, intent sin vínculo sigue pending
    const cyc2 = post.institutional_dca_cycles.find(r => r.id === 9002);
    assert.equal(cyc2 && cyc2.status, "closed", "closed cycle must remain closed after boot");
    const pOrd = post.institutional_dca_orders.find(r => r.cycle_id === 9002 && r.order_type === "final_sell");
    assert.equal(pOrd && pOrd.execution_status, "pending", "pending final_sell must NOT be reclassified/adopted at boot");
    assert.ok(!pOrd.venue_order_id, "pending final_sell must NOT gain a venue_order_id (no adoption)");
    const pInt = post.order_intents.find(r => r.client_order_id === "fase1-synth-unconfirmed");
    assert.equal(pInt && pInt.status, "pending", "unconfirmed intent must remain pending, never reconciled");
    assert.equal(diffs.length, 0, `patrimonial tables changed by boot: ${diffs}`);
    const postCounts = await allCounts();
    const techWrites = Object.keys(postCounts).filter(t => postCounts[t] !== preCounts[t] && !PATRIMONIAL.includes(t));
    step("post_boot", { patrimonial_diffs: diffs, technical_writes: techWrites.map(t => `${t}:${preCounts[t]}->${postCounts[t]}`) });

    // órdenes reales + red hacia venues: contadores exigidos, no solo ausencia
    const logText = Buffer.concat(appOut.map(b => Buffer.isBuffer(b) ? b : Buffer.from(b))).toString("utf8");
    const orderLines = logText.split("\n").filter(l => /placeOrder|addOrder|submit.*order|order.*submitted|reemit|re-emit|adopt|Using clientOrderId/i.test(l) && !/shadow|dry|test|synthetic/i.test(l));
    const venueHits = (logText.match(/revx\.revolut\.com|api\.kraken\.com|pro\.kraken\.com|signedFetch|X-Revx/gi) || []).length;
    const netblockHits = (!NO_NETBLOCK && fs.existsSync(NBFILE)) ? fs.readFileSync(NBFILE, "utf8").trim().split("\n").filter(Boolean) : [];
    const intentCountPost = (await q("SELECT count(*)::int n FROM order_intents"))[0].n;
    step("order_safety", {
      order_log_lines: orderLines.slice(0, 10), order_log_count: orderLines.length,
      venue_attempt_count: venueHits, order_intents_rows: intentCountPost,
      netblock_mode: NO_NETBLOCK ? "os_level_gate" : "preload",
      netblock_blocked_attempts: NO_NETBLOCK ? "n/a (contadores iptables del gate)" : netblockHits.length,
      netblock_targets: netblockHits.slice(0, 10),
      orion_notifications: "0 (off)",
    });
    assert.equal(orderLines.length, 0, "zero order-submission log lines required");
    assert.equal(venueHits, 0, "zero outbound venue attempts required (network-level evidence)");
    if (!NO_NETBLOCK) assert.equal(netblockHits.length, 0, `netblock recorded outbound attempts: ${netblockHits}`);
    assert.equal(intentCountPost, pre.order_intents.length, "order_intents row count must be unchanged");

    // Sello del árbol: HEAD + sha256 de scripts y código operativo ensayado.
    const shaFile = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
    let head = process.env.FASE1_HEAD_SHA || "unknown";
    if (head === "unknown") {
      try { head = require("child_process").execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); } catch {}
    }
    step("tree_seal", {
      head,
      scripts_sha256: {
        "fase1_boot_trial.cjs": shaFile(path.resolve("scripts/fase1_boot_trial.cjs")),
        "fase1_netblock.cjs": shaFile(path.resolve("scripts/fase1_netblock.cjs")),
        "RevolutXService.ts": shaFile(path.resolve("server/services/exchanges/RevolutXService.ts")),
        "MarketDataService.ts": shaFile(path.resolve("server/services/MarketDataService.ts")),
      },
    });

    report.result = "PASS";
  } catch (e) {
    fail("boot_trial", e);
    report.result = "FAIL";
  } finally {
    if (app) { try { app.kill("SIGTERM"); } catch {} await new Promise(r => setTimeout(r, 3000)); try { app.kill("SIGKILL"); } catch {} }
    try { await c.end(); } catch {}
    if (I1.pg) { try { await I1.pg.stop(); } catch {} }
    if (I1.dir) { try { fs.rmSync(I1.dir, { recursive: true, force: true }); } catch {} }
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("REPORT", REPORT);
    if (report.result === "FAIL") process.exit(1);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
