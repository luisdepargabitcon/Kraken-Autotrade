// FASE 2 — ensayo del candidato en PERFIL SEGURO + ruta migrate.ts real
// Orden 7951148759 + subsanación 7967202843 §3. PG16.11 desechable, fixtures
// 100% ficticios, sin venue real. Fail-closed: cualquier assert => exit!=0.
// v2: sin falsos verdes (snapshot exige tablas), valores exactos (sin
// parseFloat), columnas requeridas en fixtures, NULL pending (order_intents),
// marcador 038 ausente, esquema fresco+ya migrado, migrate.ts ejecutado de
// verdad, reconciliación en perfil NORMAL con venue inalcanzable, netblock
// instrumentado siempre, auditoría de métodos y writers de arranque.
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
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
    pg = new EmbeddedPostgres({ databaseDir: pgDir, port, user: "fase2", password: "fase2", persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
    await pg.initialise(); await pg.start();
    c = new Client({ host: "127.0.0.1", port, user: "fase2", password: "fase2", database: "postgres" });
    c.on("error", () => {}); await c.connect();
  }
  const q = async (s, p) => (await c.query(s, p)).rows;
  const DBURL = EXT || `postgres://fase2:fase2@127.0.0.1:${port}/postgres`;
  let app = null, appFd = null;
  const appPort = 38700 + (process.pid % 150);
  fs.mkdirSync(path.dirname(APPLOG), { recursive: true });
  // "w" — el fichero puede existir commiteado; cada ejecución mide SOLO lo suyo.
  appFd = fs.openSync(APPLOG, "w");
  const NETBLOCK = path.resolve("scripts/fase1_netblock.cjs");
  const NBFILE = path.join(os.tmpdir(), `fase2-netblock-${process.pid}.log`);
  try { fs.unlinkSync(NBFILE); } catch {}
  const baseEnv = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || process.env.SYSTEMROOT, COMSPEC: process.env.ComSpec,
    TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME || process.env.USERPROFILE,
    DATABASE_URL: DBURL, PORT: String(appPort), HOST: "127.0.0.1", NODE_ENV: "development",
    ORION_NOTIFICATIONS: "0", SESSION_SECRET: "fase2-synthetic",
    TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "",
    // netblock SIEMPRE activo (instrumentación, no frontera): cuenta intentos.
    // Con DB externa (CI) el host de la DB es el único destino permitido.
    NODE_OPTIONS: `--require ${NETBLOCK}`, FASE1_NETBLOCK_FILE: NBFILE,
    FASE1_NETBLOCK_ALLOW: EXT ? new URL(EXT).hostname : "",
  };
  const spawnApp = extra => spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "server/index.ts"],
    { env: { ...baseEnv, ...extra }, cwd: process.cwd(), stdio: ["ignore", appFd, appFd], detached: process.platform !== "win32" });
  const killApp = a => { try {
    if (process.platform !== "win32" && a && a.pid) process.kill(-a.pid, "SIGKILL");
    else if (a) a.kill("SIGKILL");
  } catch { try { a && a.kill("SIGKILL"); } catch {} } };
  const base = `http://127.0.0.1:${appPort}`;
  const waitHealth = async (ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (appExit !== null) return false;
      try { const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) }); if (r.ok) return true; } catch {}
      await sleep(2000);
    }
    return false;
  };
  let appExit = null;

  try {
    // ===== Esquema: migración EXPLÍCITA por migrate.ts (ruta real) =====
    await c.query("SET client_min_messages=warning");
    // Si el entorno ya sembró el esquema (gate CI Caso B lo hace para el
    // entrypoint real), no re-aplicar el dump (no es idempotente: CREATE
    // FUNCTION sin OR REPLACE).
    const seeded = (await q("SELECT to_regclass('public.institutional_dca_orders') AS t"))[0].t;
    if (!seeded) await c.query(fs.readFileSync(SCHEMA, "utf8"));
    await c.query("SET search_path TO public, pg_catalog");
    assert.match((await q("SHOW server_version"))[0].server_version, /^16\.11/, "PG16.11 required");

    // Las 11+105 por la RUTA REAL: spawn migrate.ts (perfil normal) — ejerce el
    // defecto original: si el lote 038 aún corriera DML, aparecería aquí.
    const mig = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "script/migrate.ts"],
      { env: { ...baseEnv, NEXA_SAFE_PROFILE: "" }, cwd: process.cwd(), stdio: ["ignore", appFd, appFd] });
    const migRc = await new Promise(r => mig.on("exit", r));
    step("migrate_path_normal", { exit: migRc });
    assert.equal(migRc, 0, `migrate.ts (perfil normal) exit ${migRc}`);
    // migrate.ts NO escribe schema_migrations (boot files no registran) —
    // el registro lo hace el wrapper in-lock explícito. Aplicamos ficheros
    // pendientes con su marca (ruta del wrapper).
    for (const f of PENDING) {
      const done = await q("SELECT 1 FROM schema_migrations WHERE id=$1", [mid(f)]);
      if (done.length) { step("migration_skipped", { id: mid(f) }); continue; }
      await c.query("BEGIN");
      try {
        await c.query(fs.readFileSync(f, "utf8"));
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), sha(f)]);
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK"); throw new Error(`migration ${mid(f)}: ${e.message}`); }
    }
    // Segunda pasada: ya migrado => idempotente, sin errores.
    const mig2 = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "script/migrate.ts"],
      { env: { ...baseEnv, NEXA_SAFE_PROFILE: "" }, cwd: process.cwd(), stdio: ["ignore", appFd, appFd] });
    const migRc2 = await new Promise(r => mig2.on("exit", r));
    step("migrate_path_idempotent", { exit: migRc2 });
    assert.equal(migRc2, 0, `migrate.ts re-run exit ${migRc2}`);
    // 105: validar DDL sin DML ni marcador falso
    const s105 = fs.readFileSync(path.resolve("db/migrations/105_idca_execution_traceability_schema.sql"), "utf8");
    assert.ok(!/^\s*(INSERT|UPDATE|DELETE|MERGE)\s/im.test(s105), "105 must be DDL-only (no DML statements)");
    const sm = await q("SELECT id FROM schema_migrations WHERE id LIKE '038%'");
    const m105 = await q("SELECT id FROM schema_migrations WHERE id = '105_idca_execution_traceability_schema'");
    step("migrated", { count: PENDING.length, false_038_markers: sm, marker_105: m105 });
    assert.equal(sm.length, 0, "no 038 marker may exist (038 file never ran)");
    assert.equal(m105.length, 1, "105 marker must exist (applied via explicit wrapper path)");

    // ===== Fixtures: columnas requeridas (falla si falta alguna) =====
    const colsCache = {};
    const ins = async (t, row) => {
      colsCache[t] ||= (await q(`SELECT column_name c FROM information_schema.columns WHERE table_name='${t}'`)).map(r => r.c);
      const missing = Object.keys(row).filter(k => !colsCache[t].includes(k));
      assert.equal(missing.length, 0, `fixture ${t}: required columns missing: ${missing}`);
      const ks = Object.keys(row);
      await c.query(`INSERT INTO ${t} (${ks.join(",")}) VALUES (${ks.map((_, i) => "$" + (i + 1)).join(",")})`, ks.map(k => row[k]));
    };
    await ins("institutional_dca_cycles", { id: 9003, pair: "BTC/USD", status: "active", mode: "live", strategy: "institutional_dca_v1",
      avg_entry_price: 90000, total_quantity: 0.02, capital_used_usd: 1800, buy_count: 2, started_at: new Date("2026-12-20"), updated_at: new Date("2026-12-21") });
    await ins("institutional_dca_orders", { cycle_id: 9003, pair: "BTC/USD", mode: "live", order_type: "base_buy", side: "buy",
      price: 91000, quantity: 0.01, gross_value_usd: 910, net_value_usd: 910, execution_status: "filled", executed_at: new Date("2026-12-20T23:00:00Z") });
    await ins("institutional_dca_orders", { cycle_id: 9003, pair: "BTC/USD", mode: "live", order_type: "safety_buy", side: "buy",
      price: 89000, quantity: 0.01, gross_value_usd: 890, net_value_usd: 890, execution_status: "filled", executed_at: new Date("2026-12-21T09:00:00Z") });
    await ins("institutional_dca_cycles", { id: 24, pair: "BTC/USD", status: "needs_reconciliation", mode: "live", strategy: "institutional_dca_v1",
      avg_entry_price: 70000, total_quantity: 0.018, capital_used_usd: 1376, buy_count: 4, started_at: new Date("2026-05-01"), updated_at: new Date("2026-12-18") });
    const states = [
      ["pending", new Date("2026-12-17")],
      ["pending", new Date("2026-10-01")],
      ["pending", new Date()],
      ["filled", new Date("2026-11-01")],
      ["needs_verification", new Date("2026-12-15")],
      ["verified", new Date("2026-10-01")],
      ["legacy_pre_hotfix", new Date("2026-09-01")],
    ];
    for (const [i, [st, ex]] of states.entries())
      await ins("institutional_dca_orders", { cycle_id: 24, pair: "BTC/USD", mode: "live", order_type: "safety_buy", side: "buy",
        buy_index: i + 10, price: 70000 + i, quantity: 0.001, gross_value_usd: 70, net_value_usd: 70, execution_status: st, executed_at: ex });
    // pending con fechas NULL: idca_orders.executed_at es NOT NULL (documentado),
    // pero reconciled_at/voided_at/venue_order_id SÍ son NULLables — un pending
    // sin ninguna fecha/verificación asociada.
    await ins("institutional_dca_orders", { cycle_id: 24, pair: "BTC/USD", mode: "live", order_type: "final_sell", side: "sell",
      price: 70000, quantity: 0.018, gross_value_usd: 1260, net_value_usd: 1260, execution_status: "pending",
      executed_at: new Date("2026-12-10"), reconciled_at: null, voided_at: null, exchange_order_id: null, needs_verification_reason: null });
    // intent pending (caso 18852): sin exchange_order_id ni precio ejecutado.
    await ins("order_intents", { client_order_id: "f2-null-pending", pair: "BTC/USD", side: "buy", status: "pending", exchange: "revolutx",
      volume: 0.5, requested_price: 60000, reason: "synthetic_null_date", internal_intent_id: "f2-18852-like", created_at: new Date("2026-12-19"), updated_at: new Date("2026-12-19") });
    await ins("order_intents", { client_order_id: "f2-synth-unconfirmed", pair: "TON/USD", side: "buy", status: "pending", exchange: "revolutx",
      volume: 96, requested_price: 5.2, reason: "synthetic_unconfirmed", created_at: new Date("2026-12-19"), updated_at: new Date("2026-12-19") });
    await ins("fisco_operations", { exchange: "revolutx", external_id: "f2-fisco-1", op_type: "buy", asset: "BTC", amount: 0.01, price_eur: 50000, total_eur: 500, executed_at: new Date("2026-06-01") });
    await ins("portfolio_holdings", { asset: "BTC", exchange: "revolutx", quantity: 0.02, cost_basis_usd: 1800, current_value_usd: 1800 });
    await ins("portfolio_reservations", { reservation_id: "f2-res-1", idempotency_key: "f2-idem-1", mode: "IDCA", exchange: "revolutx", asset: "USD", amount_usd: 500, status: "CONFIRMED" });
    step("fixtures", { orders: 9, intents: 2, cycles: 2, protected: 3 });

    // ===== Snapshot: exige cada tabla (falla si falta) — valores EXACTOS =====
    const snapshot = async () => {
      const out = {};
      for (const t of PATRIMONIAL) {
        const pk = (await q(`SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid='${t}'::regclass AND i.indisprimary ORDER BY a.attnum LIMIT 1`))[0]?.c || "1";
        // SELECT * serializa cada valor como texto nativo — comparación exacta.
        out[t] = await q(`SELECT * FROM ${t} ORDER BY ${pk === "1" ? "1" : `"${pk}"`}`);
      }
      return out;
    };
    const diffTables = (a, b) => {
      const d = [];
      for (const t of PATRIMONIAL)
        if (JSON.stringify(a[t]) !== JSON.stringify(b[t])) d.push(t);
      return d;
    };
    const pre = await snapshot();
    step("snapshot", { rows: Object.values(pre).reduce((a, r) => a + r.length, 0) });

    const FAKE_TOKEN = crypto.randomBytes(32).toString("hex");
    await c.query(`INSERT INTO nexa_auth_devices (device_id, public_key_spki_b64, roles, paired_at) VALUES ($1,$2,$3::jsonb,now()) ON CONFLICT DO NOTHING`,
      ["fase2-fictitious-device", Buffer.from(crypto.randomBytes(32)).toString("base64"), JSON.stringify(["*"])]);
    await c.query(`INSERT INTO nexa_auth_sessions (token_hash, device_id, roles, csrf_hash, created_at, expires_at) VALUES ($1,$2,$3::jsonb,$4,now(),now()+interval '1 hour')`,
      [shaHex(FAKE_TOKEN), "fase2-fictitious-device", JSON.stringify(["*"]), shaHex("f2-csrf")]);
    const preSessions = await q("SELECT token_hash FROM nexa_auth_sessions");

    // ===== BOOT 1 en perfil seguro =====
    app = spawnApp({ NEXA_SAFE_PROFILE: "qa_readonly" });
    app.on("exit", c2 => { appExit = c2; });
    const healthy = await waitHealth(180000);
    step("boot1_safe", { healthy, app_exit: appExit });
    assert.equal(healthy, true, "app must reach health in safe profile");

    const h = await (await fetch(`${base}/api/health`)).json();
    step("health_degraded", { profile: h.profile, degraded: h.degraded, trading: h.trading });
    assert.equal(h.profile, "qa_readonly"); assert.equal(h.degraded, true);

    // Auditoría de métodos: no-GET en varias rutas => 403; OPTIONS permitido.
    const METHOD_AUDIT = [
      ["POST", "/api/config"], ["PUT", "/api/config"], ["DELETE", "/api/config"],
      ["POST", "/api/institutional-dca/cycles"], ["PATCH", "/api/grid-isolated/config"],
      ["POST", "/api/spot/intents"], ["POST", "/api/auth/login"],
      ["OPTIONS", "/api/config"], ["OPTIONS", "/api/institutional-dca/cycles"],
      ["HEAD", "/api/health"], ["HEAD", "/api/institutional-dca/cycles"],
      ["GET", "/api/health"],
    ];
    const methRes = [];
    for (const [m, p] of METHOD_AUDIT) {
      const r = await fetch(base + p, { method: m, headers: { "Content-Type": "application/json", Authorization: `Bearer ${FAKE_TOKEN}` }, body: m === "POST" || m === "PUT" || m === "PATCH" ? "{}" : undefined, signal: AbortSignal.timeout(15000) });
      let err = null; try { err = (await r.clone().json()).error; } catch {}
      methRes.push({ m, p, s: r.status, err });
    }
    step("method_audit", methRes);
    for (const r of methRes) {
      if (r.m === "OPTIONS" || r.m === "HEAD" || r.m === "GET") {
        // No debe bloquearlos el PERFIL; si la capa auth normal los 401/403
        // (preexistente, igual en perfil normal), queda documentado.
        assert.notEqual(r.err, "safe_profile_read_only", `${r.m} ${r.p} must not be blocked by safe-profile guard`);
      } else {
        assert.equal(r.s, 403, `${r.m} ${r.p} must be 403 in safe profile, got ${r.s}`);
        assert.equal(r.err, "safe_profile_read_only", `${r.m} ${r.p} 403 must come from safe-profile guard, got ${r.err}`);
      }
    }
    for (const p of ["/api/institutional-dca/cycles", "/api/spot/status", "/api/grid-isolated/status"]) {
      const r = await fetch(base + p, { signal: AbortSignal.timeout(15000) });
      assert.equal(r.status, 401, `unauth ${p} must be 401, got ${r.status}`);
    }
    const auth = { Authorization: `Bearer ${FAKE_TOKEN}` };
    const gets = ["/api/institutional-dca/cycles", "/api/institutional-dca/summary", "/api/spot/status", "/api/grid-isolated/status", "/api/fisco/summary", "/api/open-positions"];
    const authRes = [];
    for (const p of gets) { const r = await fetch(base + p, { headers: auth, signal: AbortSignal.timeout(15000) }); authRes.push({ p, s: r.status }); }
    step("auth_gets", authRes);
    for (const r of authRes) assert.equal(r.s, 200, `auth GET ${r.p} must be 200, got ${r.s}`);

    // Writers de arranque: el log debe contener el marcador de omisión y NUNCA
    // las líneas de arranque de schedulers.
    let log1 = fs.readFileSync(APPLOG, "utf8");
    const writerSkipLines = (log1.match(/NEXA_SAFE_PROFILE activo/g) || []).length;
    // Solo líneas de ciclo de vida (startup/schedulers), nunca request-logs
    // [express] (sus cuerpos JSON contienen "schedulerMode"/"startedAt") ni
    // líneas [migrate] de esquema ("scheduler columns exist").
    const schedulerStarts = log1.split("\n").filter(l =>
      !/\[express\]|\[migrate\]/i.test(l) &&
      /scheduler|startScheduler/i.test(l) && /start|inici|runn|listen/i.test(l) &&
      !/DESACTIVAD|omitid|SAFE_PROFILE|skip/i.test(l)).length;
    step("writers_boot1", { skip_markers: writerSkipLines, scheduler_starts: schedulerStarts });
    assert.ok(writerSkipLines >= 1, "safe-profile skip markers expected in log");
    assert.equal(schedulerStarts, 0, "no scheduler must have actually started in safe profile");

    // ===== Invariancia tras boot 1 =====
    const post1 = await snapshot();
    const d1 = diffTables(pre, post1);
    step("invariance_boot1", { diffs: d1 });
    assert.equal(d1.length, 0, `tables changed by boot1: ${d1}`);

    // ===== BOOT 2 (restart) — invariancia por boot =====
    killApp(app); await sleep(4000); appExit = null;
    app = spawnApp({ NEXA_SAFE_PROFILE: "qa_readonly" }); app.on("exit", c2 => { appExit = c2; });
    const h2 = await waitHealth(120000);
    step("boot2_safe", { healthy: h2, app_exit: appExit });
    assert.equal(h2, true, "restart must reach health");
    const post2 = await snapshot();
    const d2 = diffTables(pre, post2);
    step("invariance_boot2", { diffs: d2 });
    assert.equal(d2.length, 0, `tables changed by boot2: ${d2}`);
    const stNow = await q("SELECT execution_status s, count(*)::int n FROM institutional_dca_orders GROUP BY 1 ORDER BY 1");
    const expect = { filled: 3, legacy_pre_hotfix: 1, needs_verification: 1, pending: 4, verified: 1 };
    for (const [k, v] of Object.entries(expect))
      assert.equal(stNow.find(r => r.s === k)?.n ?? 0, v, `state ${k} must have ${v} rows after safe boots`);

    // ===== BOOT 3 — perfil NORMAL + reconciliación real con venue caído =====
    killApp(app); await sleep(4000); appExit = null;
    app = spawnApp({ NEXA_SAFE_PROFILE: "" }); app.on("exit", c2 => { appExit = c2; });
    const h3 = await waitHealth(240000);
    step("boot3_normal_venue_down", { healthy: h3, app_exit: appExit });
    // Reconciliación ejecutada de verdad (no esperada pasiva): el exchange
    // nunca se inicializa en el ensayo => exchange_not_initialized => con el
    // fix NO reetiqueta ni recomputa; conserva y señala revisión.
    const reconEval = `
      const { runStartupReconciliation } = require(process.cwd() + '/server/services/institutionalDca/IdcaStartupReconciliationService');
      runStartupReconciliation().then(r => {
        console.log('RECON_RESULT ' + JSON.stringify({criticalErrors:r.criticalErrors.length,needsReview:r.cyclesNeedingReview,safeToStart:r.safeToStart,warnings:r.warnings.slice(0,10)}));
        process.exit(0);
      }).catch(e => { console.log('RECON_ERR ' + e.message); process.exit(1); });`;
    const recon = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "-e", reconEval],
      { env: baseEnv, cwd: process.cwd(), stdio: ["ignore", appFd, appFd] });
    const reconRc = await new Promise(r => recon.on("exit", r));
    const log3 = fs.readFileSync(APPLOG, "utf8");
    const reconOut = (log3.match(/RECON_RESULT (.+)/) || [])[1];
    step("reconcile_invoked", { exit: reconRc, result: reconOut ? JSON.parse(reconOut) : null });
    const post3 = await snapshot();
    const d3 = diffTables(pre, post3);
    const st3 = await q("SELECT execution_status s, count(*)::int n FROM institutional_dca_orders GROUP BY 1 ORDER BY 1");
    const reviewRows = await q(`SELECT count(*)::int n FROM idca_cycle_observations WHERE observation LIKE '%venue_unverifiable%' OR reason LIKE '%venue%'`).catch(() => [{ n: 0 }]);
    const venueUnver = (log3.match(/VENUE_UNVERIFIABLE/g) || []).length;
    const relabelEvents = (log3.match(/NEEDS_VERIFICATION.*marked|marked.*needs_verification/i) || []).length;
    step("reconcile_venue_down", { healthy: h3, diffs: d3, states: st3, venue_unverifiable_logs: venueUnver, relabel_logs: relabelEvents });
    assert.equal(d3.length, 0, `normal-profile boot with venue down changed tables: ${d3}`);
    for (const [k, v] of Object.entries(expect))
      assert.equal(st3.find(r => r.s === k)?.n ?? 0, v, `state ${k} must have ${v} rows after normal boot venue-down`);

    // ===== BOOT 4 — venue INICIALIZADO pero NO verificable (dictamen §4) =====
    // isInitialized() != consulta posible: exchange inicializado cuya sonda
    // (getBalance) cuelga y cuyo getOrderStatus lanza. Ni repairs ni relabels.
    const reconEval2 = `
      const { ExchangeFactory } = require(process.cwd() + '/server/services/exchanges/ExchangeFactory');
      ExchangeFactory.getTradingExchange = () => ({
        isInitialized: () => true,
        getBalance: () => new Promise(() => {}),
        getOrderStatus: async () => { throw new Error('ETIMEDOUT venue unreachable'); },
      });
      const { runStartupReconciliation } = require(process.cwd() + '/server/services/institutionalDca/IdcaStartupReconciliationService');
      runStartupReconciliation().then(r => {
        console.log('RECON_RESULT ' + JSON.stringify({criticalErrors:r.criticalErrors.length,needsReview:r.cyclesNeedingReview,safeToStart:r.safeToStart,warnings:r.warnings.slice(0,10)}));
        process.exit(0);
      }).catch(e => { console.log('RECON_ERR ' + e.message); process.exit(1); });`;
    const recon2 = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "-e", reconEval2],
      { env: baseEnv, cwd: process.cwd(), stdio: ["ignore", appFd, appFd] });
    const recon2Rc = await new Promise(r => recon2.on("exit", r));
    const log4 = fs.readFileSync(APPLOG, "utf8");
    const recon2Out = (log4.match(/RECON_RESULT (.+)/g) || []).slice(-1)[0];
    step("reconcile_init_but_unverifiable", { exit: recon2Rc, result: recon2Out ? JSON.parse(recon2Out.replace("RECON_RESULT ", "")) : null });
    const post4 = await snapshot();
    const d4 = diffTables(pre, post4);
    const st4 = await q("SELECT execution_status s, count(*)::int n FROM institutional_dca_orders GROUP BY 1 ORDER BY 1");
    step("reconcile_init_unverifiable_invariance", { diffs: d4, states: st4 });
    assert.equal(d4.length, 0, `initialized-but-unverifiable venue changed tables: ${d4}`);
    for (const [k, v] of Object.entries(expect))
      assert.equal(st4.find(r => r.s === k)?.n ?? 0, v, `state ${k} must have ${v} rows after init-but-unverifiable reconcile`);

    // ===== Seguridad: intentos medidos SIEMPRE =====
    const nbExists = fs.existsSync(NBFILE);
    const nbHits = nbExists ? fs.readFileSync(NBFILE, "utf8").trim().split("\n").filter(l => l && !l.includes("armed netblock-preload")).length : null;
    const logAll = fs.readFileSync(APPLOG, "utf8");
    const orderLines = logAll.split("\n").filter(l => /placeOrder|addOrder|submitted|reemit|adopt/i.test(l) && !/shadow|dry|synthetic|namedstatements/i.test(l));
    const intentsPost = (await q("SELECT count(*)::int n FROM order_intents"))[0].n;
    step("safety", { order_log: orderLines.length, venue_attempts_measured: nbHits, intents: intentsPost, boot3_healthy: h3 });
    assert.equal(orderLines.length, 0, "zero order log lines");
    assert.ok(nbHits !== null, "netblock instrumentation file missing — attempts NOT measured (cannot infer zero)");
    assert.equal(intentsPost, 2, "order_intents must stay 2");

    // DB read-only: no compatible — la app exige escritura para sesiones/
    // idempotencia; excepción documentada en el anexo (no ensayada aquí).

    let head = process.env.FASE1_HEAD_SHA || "unknown";
    if (head === "unknown") { try { head = require("child_process").execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); } catch {} }
    step("tree_seal", { head, changed_sha: {
      "safeProfile.ts": sha(path.resolve("server/config/safeProfile.ts")),
      "105_sql": sha(path.resolve("db/migrations/105_idca_execution_traceability_schema.sql")),
      "migrate.ts": sha(path.resolve("script/migrate.ts")),
      "IdcaStartupReconciliationService.ts": sha(path.resolve("server/services/institutionalDca/IdcaStartupReconciliationService.ts")),
      "staging_egress_guard.mjs": sha(path.resolve("scripts/staging_egress_guard.mjs")),
      "staging_barrier_apply.sh": sha(path.resolve("scripts/staging_barrier_apply.sh")),
    }});
    report.result = "PASS";
  } catch (e) { report.failures.push({ error: String(e && e.message || e).slice(0, 600) }); report.result = "FAIL"; console.error("FAIL", e.message); }
  finally {
    if (app) { try { killApp(app); } catch {} }
    try { await c.end(); } catch {}
    try { if (appFd) fs.closeSync(appFd); } catch {}
    if (pg) { try { await pg.stop(); } catch {} try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch {} }
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("REPORT", REPORT);
    process.exit(report.result === "FAIL" ? 1 : 0);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
