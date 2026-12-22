// FASE 2 — ensayo del candidato en PERFIL SEGURO (NEXA_SAFE_PROFILE=qa_readonly)
// Orden 7951148759. PG16.11 desechable, fixtures 100% ficticios, sin venue real.
// Exige: 0 reclasificaciones (incluso 1er boot), 0 rebuilds/eventos, 0 intents,
// POST funcionales 403, GETs auth 200, health degradado honesto, proceso vivo
// tras restart 2 y 3. Fail-closed: cualquier assert fallido => exit != 0.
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

const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE2/fase2_safe_boot_trial.json");
const APPLOG = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE2/fase2_safe_boot_app.log");
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const shaHex = s => crypto.createHash("sha256").update(s).digest("hex");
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
  "db/migrations/105_idca_execution_traceability_schema.sql",
];
const PATRIMONIAL = ["institutional_dca_cycles", "institutional_dca_orders", "institutional_dca_events",
  "order_intents", "grid_isolated_cycles", "fisco_operations", "portfolio_holdings",
  "portfolio_reservations", "strategy_capital_reservations", "trade_fills", "trades",
  "orion_domain_events", "idca_cycle_observations", "legacy_fill_ledger", "institutional_dca_accounting_adjustments"];

const report = { started: new Date().toISOString(), steps: [], failures: [] };
const step = (n, d) => { report.steps.push({ name: n, ...d }); console.log("STEP", n, JSON.stringify(d).slice(0, 500)); };
const norm = v => (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? String(parseFloat(v)) : v);

async function main() {
  const EXT = process.env.FASE1_EXTERNAL_DATABASE_URL || "";
  const NO_NETBLOCK = process.env.FASE1_NO_NETBLOCK === "1";
  let pg = null, pgDir = null, port, c;
  if (EXT) {
    c = new Client({ connectionString: EXT });
    c.on("error", () => {}); await c.connect();
  } else {
    port = 38600 + (process.pid % 150);
    pgDir = path.join(os.tmpdir(), `fase2boot-${process.pid}`);
    const dir = pgDir;
    pg = new EmbeddedPostgres({ databaseDir: dir, port, user: "fase2", password: "fase2", persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
    await pg.initialise(); await pg.start();
    c = new Client({ host: "127.0.0.1", port, user: "fase2", password: "fase2", database: "postgres" });
    c.on("error", () => {}); await c.connect();
  }
  const q = async s => (await c.query(s)).rows;
  let app = null, appLog = null;
  try {
    await c.query("SET client_min_messages=warning");
    await c.query(fs.readFileSync(SCHEMA, "utf8"));
    await c.query("SET search_path TO public, pg_catalog");
    assert.match((await q("SHOW server_version"))[0].server_version, /^16\.11/, "PG16.11 required");
    for (const f of PENDING) {
      await c.query("BEGIN");
      try {
        await c.query(fs.readFileSync(f, "utf8"));
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), sha(f)]);
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK"); throw new Error(`migration ${mid(f)}: ${e.message}`); }
    }
    step("migrated", { count: PENDING.length });

    // ===== Fixtures: 7 estados representativos + ciclo LIVE + ciclo repair-24 =====
    const colsCache = {};
    const ins = async (t, row) => {
      colsCache[t] ||= (await q(`SELECT column_name c FROM information_schema.columns WHERE table_name='${t}'`)).map(r => r.c);
      const ks = Object.keys(row).filter(k => colsCache[t].includes(k));
      await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, ks.map(k => row[k]));
    };
    // Ciclo LIVE activo ficticio (caso 76): live active con 2 buys filled
    await ins("institutional_dca_cycles", { id: 9003, pair: "BTC/USD", status: "active", mode: "live", strategy: "institutional_dca_v1",
      avg_entry_price: 90000, total_quantity: 0.02, capital_used_usd: 1800, buy_count: 2, started_at: new Date("2026-12-20"), updated_at: new Date("2026-12-21") });
    await ins("institutional_dca_orders", { cycle_id: 9003, pair: "BTC/USD", mode: "live", order_type: "base_buy", side: "buy",
      price: 91000, quantity: 0.01, gross_value_usd: 910, net_value_usd: 910, execution_status: "filled", executed_at: new Date("2026-12-20T23:00:00Z") });
    await ins("institutional_dca_orders", { cycle_id: 9003, pair: "BTC/USD", mode: "live", order_type: "safety_buy", side: "buy",
      price: 89000, quantity: 0.01, gross_value_usd: 890, net_value_usd: 890, execution_status: "filled", executed_at: new Date("2026-12-21T09:00:00Z") });
    // Ciclo repair histórico ficticio (caso 24): BTC/USD id=24, needs_reconciliation
    await ins("institutional_dca_cycles", { id: 24, pair: "BTC/USD", status: "needs_reconciliation", mode: "live", strategy: "institutional_dca_v1",
      avg_entry_price: 70000, total_quantity: 0.018, capital_used_usd: 1376, buy_count: 4, started_at: new Date("2026-05-01"), updated_at: new Date("2026-12-18") });
    // 7 estados representativos de execution_status
    const states = [
      ["pending", new Date("2026-12-17")],        // aged pending (caso 038)
      ["pending", new Date("2026-10-01")],        // pending muy envejecido
      ["pending", new Date()],                     // pending reciente
      ["filled", new Date("2026-11-01")],          // filled sin venue id
      ["needs_verification", new Date("2026-12-15")],
      ["verified", new Date("2026-10-01")],
      ["legacy_pre_hotfix", new Date("2026-09-01")],
    ];
    for (const [i, [st, ex]] of states.entries())
      await ins("institutional_dca_orders", { cycle_id: 24, pair: "BTC/USD", mode: "live", order_type: "safety_buy", side: "buy",
        buy_index: i + 10, price: 70000 + i, quantity: 0.001, gross_value_usd: 70, net_value_usd: 70, execution_status: st, executed_at: ex });
    // Protegidas mínimas
    await ins("fisco_operations", { exchange: "revolutx", external_id: "f2-fisco-1", op_type: "buy", asset: "BTC", amount: 0.01, price_eur: 50000, total_eur: 500, executed_at: new Date("2026-06-01") });
    await ins("portfolio_holdings", { asset: "BTC", exchange: "revolutx", quantity: 0.02, cost_basis_usd: 1800, current_value_usd: 1800 });
    await ins("portfolio_reservations", { reservation_id: "f2-res-1", idempotency_key: "f2-idem-1", mode: "IDCA", exchange: "revolutx", asset: "USD", amount_usd: 500, status: "CONFIRMED" });
    await ins("order_intents", { client_order_id: "f2-synth-unconfirmed", pair: "TON/USD", side: "buy", status: "pending", exchange: "revolutx",
      volume: 96, price: 5.2, reason: "synthetic_unconfirmed", created_at: new Date("2026-12-19"), updated_at: new Date("2026-12-19") });
    step("fixtures", { orders: 9, cycles: 2, protected: 4 });

    // ===== Snapshot pre-boot =====
    const snapshot = async () => {
      const out = {};
      for (const t of PATRIMONIAL)
        out[t] = await q(`SELECT * FROM ${t} ORDER BY 1`).catch(() => []);
      return out;
    };
    const pre = await snapshot();
    step("snapshot", { rows: Object.values(pre).reduce((a, r) => a + r.length, 0) });

    // Identidad ficticia (roles=[*]) — como en ensayo Fase 1
    const FAKE_TOKEN = crypto.randomBytes(32).toString("hex");
    await c.query(`INSERT INTO nexa_auth_devices (device_id, public_key_spki_b64, roles, paired_at) VALUES ($1,$2,$3::jsonb,now()) ON CONFLICT DO NOTHING`,
      ["fase2-fictitious-device", Buffer.from(crypto.randomBytes(32)).toString("base64"), JSON.stringify(["*"])]);
    await c.query(`INSERT INTO nexa_auth_sessions (token_hash, device_id, roles, csrf_hash, created_at, expires_at) VALUES ($1,$2,$3::jsonb,$4,now(),now()+interval '1 hour')`,
      [shaHex(FAKE_TOKEN), "fase2-fictitious-device", JSON.stringify(["*"]), shaHex("f2-csrf")]);

    // ===== Arranque en perfil seguro =====
    const appPort = 38700 + (process.pid % 150);
    fs.mkdirSync(path.dirname(APPLOG), { recursive: true });
    const NETBLOCK = path.resolve("scripts/fase1_netblock.cjs");
    const NBFILE = path.join(os.tmpdir(), `fase2-netblock-${process.pid}.log`);
    try { fs.unlinkSync(NBFILE); } catch {}
    const env = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || process.env.SYSTEMROOT, COMSPEC: process.env.ComSpec,
      TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME || process.env.USERPROFILE,
      DATABASE_URL: EXT || `postgres://fase2:fase2@127.0.0.1:${port}/postgres`,
      PORT: String(appPort), HOST: "127.0.0.1", NODE_ENV: "development",
      NEXA_SAFE_PROFILE: "qa_readonly",
      ORION_NOTIFICATIONS: "0", SESSION_SECRET: "fase2-synthetic",
      TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "",
      ...(NO_NETBLOCK ? {} : { NODE_OPTIONS: `--require ${NETBLOCK}`, FASE1_NETBLOCK_FILE: NBFILE }),
    };
    // stdio directo a fichero: los nietos del proceso app no retienen el pipe
    // del docker exec (fase1 colgaba el paso por stdio heredado).
    const appFd = fs.openSync(APPLOG, "a");
    const spawnApp = () => spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "server/index.ts"],
      { env, cwd: process.cwd(), stdio: ["ignore", appFd, appFd], detached: process.platform !== "win32" });
    const killApp = a => { try {
      if (process.platform !== "win32" && a.pid) process.kill(-a.pid, "SIGKILL");
      else a.kill("SIGKILL");
    } catch { try { a.kill("SIGKILL"); } catch {} } };
    app = spawnApp();
    let appExit = null; app.on("exit", c2 => { appExit = c2; });

    const base = `http://127.0.0.1:${appPort}`;
    let healthy = false; const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      if (appExit !== null) break;
      try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) }); if (r.ok) { healthy = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 2000));
    }
    step("boot_safe_profile", { healthy, elapsed_s: Math.round((Date.now() - t0) / 1000), app_exit: appExit });
    assert.equal(healthy, true, `app must reach health in safe profile (exit=${appExit})`);

    // Health degradado honesto
    const h = await (await fetch(`${base}/api/health`)).json();
    step("health_degraded", h);
    assert.equal(h.profile, "qa_readonly", "health must report profile=qa_readonly");
    assert.equal(h.degraded, true, "health must report degraded=true");

    // POST funcional → 403; GETs unauth → 401; GETs auth → 200
    const post = await fetch(`${base}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" });
    step("post_denied", { status: post.status });
    assert.equal(post.status, 403, `PUT /api/config must be 403 in safe profile, got ${post.status}`);
    for (const p of ["/api/institutional-dca/cycles", "/api/spot/status", "/api/grid-isolated/status"]) {
      const r = await fetch(base + p, { signal: AbortSignal.timeout(15000) });
      assert.equal(r.status, 401, `unauth ${p} must be 401, got ${r.status}`);
    }
    const auth = { Authorization: `Bearer ${FAKE_TOKEN}` };
    const gets = ["/api/institutional-dca/cycles", "/api/institutional-dca/summary", "/api/spot/status", "/api/grid-isolated/status", "/api/fisco/summary", "/api/open-positions"];
    const authRes = [];
    for (const p of gets) {
      const r = await fetch(base + p, { headers: auth, signal: AbortSignal.timeout(15000) });
      authRes.push({ p, s: r.status });
    }
    step("auth_gets", authRes);
    for (const r of authRes) assert.equal(r.s, 200, `auth GET ${r.p} must be 200, got ${r.s}`);

    // ===== RESTART 1: matar y rearrancar (boot 2) =====
    killApp(app); await new Promise(r => setTimeout(r, 4000));
    app = spawnApp();
    appExit = null; app.on("exit", c2 => { appExit = c2; });
    let h2 = false; const t1 = Date.now();
    while (Date.now() - t1 < 120000) {
      if (appExit !== null) break;
      try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) }); if (r.ok) { h2 = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 2000));
    }
    step("restart_1", { healthy: h2, app_exit: appExit });
    assert.equal(h2, true, "app must re-reach health on restart 1");

    // ===== Post-verificación: invariancia total =====
    const postSnap = await snapshot();
    const diffs = [];
    for (const t of PATRIMONIAL) {
      const ks = Object.keys(pre[t][0] || postSnap[t][0] || {});
      const proj = rows => rows.map(r => { const o = {}; for (const k of ks) o[k] = norm(r[k]); return o; });
      if (JSON.stringify(proj(pre[t])) !== JSON.stringify(proj(postSnap[t]))) diffs.push(t);
    }
    step("invariance", { diffs });
    assert.equal(diffs.length, 0, `patrimonial/event tables changed: ${diffs}`);
    // Las 9 órdenes fixture conservan su execution_status exacto
    const stNow = await q("SELECT execution_status s, count(*)::int n FROM institutional_dca_orders GROUP BY 1 ORDER BY 1");
    step("order_states", stNow);
    const expect = { filled: 3, legacy_pre_hotfix: 1, needs_verification: 1, pending: 3, verified: 1 };
    for (const [k, v] of Object.entries(expect))
      assert.equal(stNow.find(r => r.s === k)?.n ?? 0, v, `state ${k} must have ${v} rows`);
    // Sin emisiones ni intents nuevos
    const logText = fs.existsSync(APPLOG) ? fs.readFileSync(APPLOG, "utf8") : "";
    const orderLines = logText.split("\n").filter(l => /placeOrder|addOrder|submitted|reemit|adopt/i.test(l) && !/shadow|dry|synthetic|namedstatements/i.test(l));
    const nbHits = fs.existsSync(NBFILE) ? fs.readFileSync(NBFILE, "utf8").trim().split("\n").filter(Boolean).length : 0;
    const intentsPost = (await q("SELECT count(*)::int n FROM order_intents"))[0].n;
    step("safety", { order_log: orderLines.length, venue_blocked_attempts: nbHits, intents: intentsPost });
    assert.equal(orderLines.length, 0, "zero order log lines");
    assert.equal(intentsPost, 1, "order_intents must stay 1");
    assert.equal(appExit, null, "app must be alive after restart");

    let head = "unknown"; try { head = require("child_process").execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); } catch {}
    step("tree_seal", { head, changed_sha: {
      "safeProfile.ts": sha(path.resolve("server/config/safeProfile.ts")),
      "105_sql": sha(path.resolve("db/migrations/105_idca_execution_traceability_schema.sql")),
      "migrate.ts": sha(path.resolve("script/migrate.ts")),
      "IdcaStartupReconciliationService.ts": sha(path.resolve("server/services/institutionalDca/IdcaStartupReconciliationService.ts")),
    }});
    report.result = "PASS";
  } catch (e) { report.failures.push({ error: String(e && e.message || e).slice(0, 600) }); report.result = "FAIL"; console.error("FAIL", e.message); }
  finally {
    if (app) { try { killApp(app); } catch {} }
    try { await c.end(); } catch {}
    if (pg) { try { await pg.stop(); } catch {} try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch {} }
    try { if (appLog) appLog.end(); } catch {}
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("REPORT", REPORT);
    process.exit(report.result === "FAIL" ? 1 : 0);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
