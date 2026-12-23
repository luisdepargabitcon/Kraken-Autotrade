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
    // api_config CONECTADA con secretos 100% sintéticos: el defecto subsanado es
    // que el perfil seguro ni siquiera lea credenciales — si lo hiciera,
    // ExchangeFactory/Kraken/Telegram intentarían DNS/HTTP (netblock lo cuenta).
    await ins("api_config", { kraken_api_key: "F2SYNTH_KRAKEN_KEY", kraken_api_secret: "F2SYNTH_KRAKEN_SECRET",
      kraken_connected: true, kraken_enabled: true, revolutx_api_key: "F2SYNTH_RVX_KEY",
      revolutx_private_key: "F2SYNTH_RVX_PRIV", revolutx_connected: true, revolutx_enabled: true,
      trading_exchange: "kraken", data_exchange: "kraken", active_exchange: "kraken",
      telegram_token: "F2SYNTH_TG_TOKEN", telegram_chat_id: "F2SYNTH_TG_CHAT", telegram_connected: true });
    // Filas de configuración por defecto: los getters insertan-on-empty
    // (write-on-read). Con rol read-only el patrón quedaría denegado — el
    // fixture representa el estado real (una config siempre existente).
    for (const t of ["bot_config", "trading_engine_controls"])
      await c.query(`INSERT INTO ${t} (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM ${t})`);
    // getIdcaConfig hace UPDATE-on-read si execution_fees_json es NULL —
    // poblarla evita la escritura bajo rol read-only (puede ya existir fila).
    await c.query(`INSERT INTO institutional_dca_config (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM institutional_dca_config)`);
    await c.query(`UPDATE institutional_dca_config SET execution_fees_json='{"exchange":"revolut_x","makerFeePct":0,"takerFeePct":0.0009}'::jsonb WHERE execution_fees_json IS NULL`);
    step("fixtures", { orders: 9, intents: 2, cycles: 2, protected: 3, api_config_connected: true, config_rows_seeded: true });

    // ===== Snapshot: exige cada tabla (falla si falta) — valores EXACTOS =====
    // Cobertura: patrimoniales + sinks de observabilidad + auth/api_config.
    // En perfil seguro NINGUNA puede cambiar (ni siquiera por logging).
    const TECH_WATCH = ["server_logs", "bot_events", "api_config", "nexa_auth_devices",
      "nexa_auth_sessions", "nexa_auth_challenges", "nexa_auth_pair_codes",
      "bot_config", "trading_engine_controls", "institutional_dca_config"];
    const ALL_WATCHED = [...PATRIMONIAL, ...TECH_WATCH];
    const snapshot = async () => {
      const out = {};
      for (const t of ALL_WATCHED) {
        const pk = (await q(`SELECT a.attname c FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid='${t}'::regclass AND i.indisprimary ORDER BY a.attnum LIMIT 1`))[0]?.c || "1";
        // SELECT * serializa cada valor como texto nativo — comparación exacta.
        out[t] = await q(`SELECT * FROM ${t} ORDER BY ${pk === "1" ? "1" : `"${pk}"`}`);
      }
      // Secuencias: avance = escritura.
      out.__sequences = await q(`SELECT sequencename s, last_value::text v FROM pg_sequences WHERE schemaname='public' ORDER BY 1`);
      return out;
    };
    const diffTables = (a, b, list, skipSeq = false) => {
      const d = [];
      for (const t of list || ALL_WATCHED)
        if (JSON.stringify(a[t]) !== JSON.stringify(b[t])) d.push(t);
      if (!skipSeq && JSON.stringify(a.__sequences) !== JSON.stringify(b.__sequences)) d.push("__sequences");
      return d;
    };
    const FAKE_TOKEN = crypto.randomBytes(32).toString("hex");
    await c.query(`INSERT INTO nexa_auth_devices (device_id, public_key_spki_b64, roles, paired_at) VALUES ($1,$2,$3::jsonb,now()) ON CONFLICT DO NOTHING`,
      ["fase2-fictitious-device", Buffer.from(crypto.randomBytes(32)).toString("base64"), JSON.stringify(["*"])]);
    await c.query(`INSERT INTO nexa_auth_sessions (token_hash, device_id, roles, csrf_hash, created_at, expires_at) VALUES ($1,$2,$3::jsonb,$4,now(),now()+interval '1 hour')`,
      [shaHex(FAKE_TOKEN), "fase2-fictitious-device", JSON.stringify(["*"]), shaHex("f2-csrf")]);
    const pre = await snapshot();
    step("snapshot", { rows: Object.values(pre).reduce((a, r) => a + (Array.isArray(r) ? r.length : 0), 0) });

    // ===== Rol read-only NO propietario para los boots seguros =====
    // La app conecta como rol sin privilegios de escritura: cualquier mutación
    // residual (INSERT/UPDATE/DELETE/DDL) queda denegada por el propio PG —
    // instrumentación de base de datos, no deducción por logs.
    await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fase2ro') THEN CREATE ROLE fase2ro LOGIN PASSWORD 'fase2ro'; END IF; END $$`);
    await c.query(`GRANT CONNECT ON DATABASE postgres TO fase2ro; GRANT USAGE ON SCHEMA public TO fase2ro;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO fase2ro; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fase2ro;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO fase2ro;`);
    const RO_URL = DBURL.replace(/^(postgres(?:ql)?:\/\/)[^@]+@/, "$1fase2ro:fase2ro@");
    step("ro_role", { url_masked: RO_URL.replace(/fase2ro:[^@]+@/, "fase2ro:***@") });

    // ===== BOOT 1 en perfil seguro (rol read-only NO propietario) =====
    app = spawnApp({ NEXA_SAFE_PROFILE: "qa_readonly", DATABASE_URL: RO_URL });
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

    // Credenciales/clientes: con api_config conectada y secretos sintéticos,
    // el perfil seguro NO debe inicializar NADA (orden §1.2).
    const credInit = log1.split("\n").filter(l =>
      /ExchangeFactory initialized|Kraken API credentials loaded|Telegram credentials loaded|TelegramService injected/i.test(l));
    const credSkip = /credenciales\/ExchangeFactory\/Kraken\/Telegram\/TradingEngine NO inicializados/.test(log1);
    step("credentials_gated", { init_lines: credInit, skip_marker: credSkip });
    assert.equal(credInit.length, 0, `credential/client init lines in safe profile: ${credInit}`);
    assert.ok(credSkip, "safe-profile credentials skip marker expected");

    // Mutaciones SIN autenticación también => 403 safe_profile (guard previo a auth).
    const unauthMut = [];
    for (const [m, p] of [["POST", "/api/config"], ["PUT", "/api/config"], ["PATCH", "/api/grid-isolated/config"], ["DELETE", "/api/config"]]) {
      const r = await fetch(base + p, { method: m, headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(15000) });
      let err = null; try { err = (await r.clone().json()).error; } catch {}
      unauthMut.push({ m, p, s: r.status, err });
    }
    step("unauth_mutations", unauthMut);
    for (const r of unauthMut) assert.equal(r.s, 403, `unauth ${r.m} ${r.p} must be 403, got ${r.s}`);

    // FISCO lectura autenticada con esquema correcto => 200 real (no defaults).
    const fiscoCfg = await fetch(`${base}/api/fisco/alerts/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const fiscoBody = await fiscoCfg.clone().json().catch(() => ({}));
    step("fisco_read_schema_ok", { status: fiscoCfg.status, body: fiscoBody });
    assert.equal(fiscoCfg.status, 200, `fisco config GET must be 200 with correct schema, got ${fiscoCfg.status}`);
    // ORIÓN lectura autenticada.
    const orionH = await fetch(`${base}/api/orion/health`, { headers: auth, signal: AbortSignal.timeout(15000) });
    step("orion_read", { status: orionH.status });
    assert.equal(orionH.status, 200, `orion health must be 200, got ${orionH.status}`);

    // ===== Invariancia tras boot 1 =====
    const post1 = await snapshot();
    const d1 = diffTables(pre, post1);
    step("invariance_boot1", { diffs: d1 });
    assert.equal(d1.length, 0, `tables changed by boot1: ${d1}`);

    // ===== BOOT 2 (restart) — invariancia por boot =====
    killApp(app); await sleep(4000); appExit = null;
    app = spawnApp({ NEXA_SAFE_PROFILE: "qa_readonly", DATABASE_URL: RO_URL }); app.on("exit", c2 => { appExit = c2; });
    const h2 = await waitHealth(120000);
    step("boot2_safe", { healthy, h2: h2 === true, app_exit: appExit });
    assert.equal(h2, true, "restart must reach health");
    const post2 = await snapshot();
    const d2 = diffTables(pre, post2);
    step("invariance_boot2", { diffs: d2 });
    assert.equal(d2.length, 0, `tables changed by boot2: ${d2}`);
    const stNow = await q("SELECT execution_status s, count(*)::int n FROM institutional_dca_orders GROUP BY 1 ORDER BY 1");
    const expect = { filled: 3, legacy_pre_hotfix: 1, needs_verification: 1, pending: 4, verified: 1 };
    for (const [k, v] of Object.entries(expect))
      assert.equal(stNow.find(r => r.s === k)?.n ?? 0, v, `state ${k} must have ${v} rows after safe boots`);

    // ===== Instrumentación tras boots seguros =====
    // Netblock: cero intentos externos REALES durante boot1+boot2 (no inferido —
    // cada intento queda registrado por el preload). Las líneas "armed" son la
    // prueba de que la medición estaba activa.
    const nbLines = fs.existsSync(NBFILE) ? fs.readFileSync(NBFILE, "utf8").trim().split("\n").filter(l => l && !l.includes("armed netblock-preload")) : null;
    report.venue_attempts = { safe_boots: nbLines === null ? null : nbLines.length };
    step("netblock_safe_boots", { attempts: nbLines });
    assert.ok(nbLines !== null, "netblock instrumentation file missing — attempts NOT measured");
    assert.equal(nbLines.length, 0, `external attempts during safe boots: ${nbLines}`);
    // Rol read-only: cero errores de permiso en el segmento seguro del log —
    // cualquier intento residual de escritura habría denegado PG.
    const logSafe = fs.readFileSync(APPLOG, "utf8");
    const permErrors = logSafe.split("\n").filter(l => /permission denied|must be owner|cannot execute.*read-only/i.test(l));
    step("ro_role_violations", { count: permErrors.length });
    assert.equal(permErrors.length, 0, `residual write attempts under read-only role: ${permErrors}`);

    // ===== BOOT 2b — FISCO con esquema AUSENTE => degradado explícito, sin DDL =====
    // El test (superusuario) renombra las tablas: la app en perfil seguro debe
    // diagnosticar por lectura y devolver 503, jamás recrear/reparar.
    killApp(app); await sleep(4000); appExit = null;
    await c.query("ALTER TABLE fisco_alert_config RENAME TO fisco_alert_config_bak");
    await c.query("ALTER TABLE fisco_sync_history RENAME TO fisco_sync_history_bak");
    app = spawnApp({ NEXA_SAFE_PROFILE: "qa_readonly", DATABASE_URL: RO_URL }); app.on("exit", c2 => { appExit = c2; });
    const h2b = await waitHealth(120000);
    step("boot2b_fisco_missing", { healthy: h2b });
    assert.equal(h2b, true, "safe boot with missing fisco schema must reach health");
    const fiscoDeg = await fetch(`${base}/api/fisco/alerts/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const fiscoDegBody = await fiscoDeg.clone().json().catch(() => ({}));
    step("fisco_degraded", { status: fiscoDeg.status, body: fiscoDegBody });
    assert.equal(fiscoDeg.status, 503, `fisco GET with absent schema must be 503 degraded, got ${fiscoDeg.status}`);
    assert.equal(fiscoDegBody.error, "fisco_schema_unavailable", `expected fisco_schema_unavailable, got ${JSON.stringify(fiscoDegBody)}`);
    assert.equal(fiscoDegBody.reason, "schema_missing", `expected reason=schema_missing, got ${JSON.stringify(fiscoDegBody)}`);
    // Ninguna reparación: las tablas siguen ausentes (bajo sus nombres renombrados).
    const fiscoStillMissing = (await q("SELECT count(*)::int n FROM information_schema.tables WHERE table_name IN ('fisco_alert_config','fisco_sync_history')"))[0].n;
    assert.equal(fiscoStillMissing, 0, `safe profile must NOT recreate fisco tables, found ${fiscoStillMissing}`);
    killApp(app); await sleep(4000); appExit = null;
    await c.query("ALTER TABLE fisco_alert_config_bak RENAME TO fisco_alert_config");
    await c.query("ALTER TABLE fisco_sync_history_bak RENAME TO fisco_sync_history");
    step("fisco_restored", {});

    // ===== BOOT 2c — orden 7995319023: fila EXISTENTE con fees NULL (cero
    // UPDATE), config VACÍA (defaults efímeros), GRID efímera/con fila,
    // market-context aislado 503, FISCO denied + TRANSITORIO → 200 =====
    // Orden 7992700121 §A.1/A.2: las rutas GET/bootstrap NO presembradas deben
    // leer puro: tablas vacías → defaults efímeros marcados, jamás INSERT/
    // UPDATE/secuencias. FISCO con SELECT revocado → 503 fisco_unavailable
    // reason=permission_denied (distinto de schema_missing, nunca 200 falso).
    const CFG_SEQS = "'bot_config_id_seq','trading_engine_controls_id_seq','institutional_dca_config_id_seq','grid_isolated_configs_id_seq'";
    const cfgSeqsPre = await q(`SELECT sequencename s, last_value::text v FROM pg_sequences WHERE schemaname='public' AND sequencename IN (${CFG_SEQS}) ORDER BY 1`);
    // Backups ANTES del UPDATE de fees: la restauración final debe devolver la
    // fila con fees POBLADOS (invariancia exacta contra el snapshot `pre`).
    await c.query("CREATE TEMP TABLE bak_botcfg AS SELECT * FROM bot_config; CREATE TEMP TABLE bak_tec AS SELECT * FROM trading_engine_controls; CREATE TEMP TABLE bak_idc AS SELECT * FROM institutional_dca_config");
    await c.query("UPDATE institutional_dca_config SET execution_fees_json = NULL");
    // (a) Fila EXISTENTE con execution_fees_json NULL — aserción explícita
    // previa al boot: i>=1 y i_null>=1. Snapshot xmin/updated_at para probar
    // cero UPDATE real tras los GETs.
    const feesPre = (await q(`SELECT count(*)::int i, count(*) FILTER (WHERE execution_fees_json IS NULL)::int i_null,
      max(xmin::text) xmax, max(updated_at)::text uat FROM institutional_dca_config`))[0];
    step("idca_null_fees_precondition", feesPre);
    assert.ok(feesPre.i >= 1 && feesPre.i_null >= 1, `institutional_dca_config must have an existing row with NULL fees before boot2c: ${JSON.stringify(feesPre)}`);
    await c.query("REVOKE SELECT ON fisco_alert_config, fisco_sync_history FROM fase2ro");
    await c.query("DELETE FROM grid_isolated_configs"); // tabla grid VACÍA → config efímera esperada
    killApp(app); await sleep(4000); appExit = null;
    app = spawnApp({ NEXA_SAFE_PROFILE: "qa_readonly", DATABASE_URL: RO_URL }); app.on("exit", c2 => { appExit = c2; });
    const h2c = await waitHealth(120000);
    step("boot2c_empty_config", { healthy: h2c });
    assert.equal(h2c, true, "safe boot with empty config tables must reach health");

    // (a) Fila existente con fees NULL: GETs que llaman getIdcaConfig → 200 y
    // executionFeesJson inyectado SOLO en memoria (cero UPDATE en la fila).
    const idcaCfgRes = await fetch(`${base}/api/institutional-dca/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const idcaCfgBody = await idcaCfgRes.clone().json().catch(() => ({}));
    const idcaSumRes = await fetch(`${base}/api/institutional-dca/summary`, { headers: auth, signal: AbortSignal.timeout(15000) });
    step("idca_null_fees_gets", { config: idcaCfgRes.status, summary: idcaSumRes.status, feesInjected: idcaCfgBody.executionFeesJson ?? null });
    assert.equal(idcaCfgRes.status, 200, `GET /config with NULL-fees row must be 200, got ${idcaCfgRes.status}`);
    assert.equal(idcaSumRes.status, 200, `GET /summary with NULL-fees row must be 200, got ${idcaSumRes.status}`);
    assert.ok(idcaCfgBody.executionFeesJson && typeof idcaCfgBody.executionFeesJson === "object",
      `executionFeesJson default must be injected in-memory, got ${JSON.stringify(idcaCfgBody.executionFeesJson)}`);
    const feesPost = (await q(`SELECT count(*)::int i, count(*) FILTER (WHERE execution_fees_json IS NULL)::int i_null,
      max(xmin::text) xmax, max(updated_at)::text uat FROM institutional_dca_config`))[0];
    step("idca_null_fees_invariance", { pre: feesPre, post: feesPost });
    assert.deepEqual(feesPost, feesPre, `existing-row NULL-fees GETs must not UPDATE the row (xmin/updated_at/count/fees): ${JSON.stringify({ feesPre, feesPost })}`);

    // (c) GRID config: tabla vacía → 200 efímera marcada, cero INSERT.
    const gridEmpty = await fetch(`${base}/api/grid-isolated/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const gridEmptyBody = await gridEmpty.clone().json().catch(() => ({}));
    step("grid_config_empty", { status: gridEmpty.status, eph: gridEmptyBody._ephemeral === true, id: gridEmptyBody.id, mode: gridEmptyBody.mode });
    assert.equal(gridEmpty.status, 200, `GET grid config with empty table must be 200 ephemeral, got ${gridEmpty.status}`);
    assert.equal(gridEmptyBody._ephemeral, true, `grid config must be marked _ephemeral, got ${JSON.stringify(gridEmptyBody).slice(0, 300)}`);
    assert.equal(gridEmptyBody.id, "", "ephemeral grid config must have id=\"\"");
    assert.equal((await q("SELECT count(*)::int n FROM grid_isolated_configs"))[0].n, 0, "empty grid config GET must not INSERT");
    // GRID config: fila presente → 200 normal sin _ephemeral. Inserción por
    // superusuario con id explícito (no avanza la secuencia — escritura del
    // fixture, no de la app). xmin registrado para probar cero UPDATE/rewrite.
    await c.query(`INSERT INTO grid_isolated_configs (id, pair, mode) VALUES (42, 'QA-SYN/USD', 'OFF')`);
    const gridXmin = (await q("SELECT xmin::text x FROM grid_isolated_configs WHERE id=42"))[0].x;
    const gridRow = await fetch(`${base}/api/grid-isolated/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const gridRowBody = await gridRow.clone().json().catch(() => ({}));
    step("grid_config_row", { status: gridRow.status, id: gridRowBody.id, eph: gridRowBody._ephemeral === true, pair: gridRowBody.pair });
    assert.equal(gridRow.status, 200, `GET grid config with row must be 200, got ${gridRow.status}`);
    assert.equal(gridRowBody.id, "42", `grid config must read the stored row, got id=${gridRowBody.id}`);
    assert.notEqual(gridRowBody._ephemeral, true, "stored grid config must NOT be marked _ephemeral");

    // (1b) Market-context preview: fuente de venue aislada → 503 degradado
    // sanitizado (source_isolated), jamás 500 ni conexión externa.
    const mcRes = await fetch(`${base}/api/institutional-dca/market-context/preview`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const mcBody = await mcRes.clone().json().catch(() => ({}));
    const mcResPair = await fetch(`${base}/api/institutional-dca/market-context/preview/BTC%2FUSD`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const mcBodyPair = await mcResPair.clone().json().catch(() => ({}));
    step("market_context_isolated", { list: { s: mcRes.status, b: mcBody }, pair: { s: mcResPair.status, b: mcBodyPair } });
    for (const [r, b] of [[mcRes, mcBody], [mcResPair, mcBodyPair]]) {
      assert.equal(r.status, 503, `market-context must be 503 degraded in safe profile, got ${r.status}`);
      assert.equal(b.error, "market_data_isolated", `expected market_data_isolated, got ${JSON.stringify(b)}`);
      assert.equal(b.degraded, true); assert.equal(b.profile, "qa_readonly");
      assert.equal(b.reason, "source_isolated", `expected source_isolated, got ${b.reason}`);
    }

    // Config VACÍA (borrado real): defaults efímeros marcados, jamás INSERT.
    await c.query("DELETE FROM bot_config; DELETE FROM trading_engine_controls; DELETE FROM institutional_dca_config");
    const cfgGets = [];
    for (const p of ["/api/config", "/api/institutional-dca/summary"]) {
      const r = await fetch(base + p, { headers: auth, signal: AbortSignal.timeout(15000) });
      const body = await r.clone().json().catch(() => ({}));
      cfgGets.push({ p, s: r.status, eph: body._ephemeral === true || JSON.stringify(body).includes("_ephemeral") });
    }
    step("config_empty_gets", cfgGets);
    for (const g of cfgGets) assert.equal(g.s, 200, `GET ${g.p} with empty config table must be 200 ephemeral, got ${g.s}`);
    // FISCO con permiso denegado: 503 fisco_unavailable reason=permission_denied.
    const fiscoDen = await fetch(`${base}/api/fisco/alerts/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const fiscoDenBody = await fiscoDen.clone().json().catch(() => ({}));
    step("fisco_denied", { status: fiscoDen.status, body: fiscoDenBody });
    assert.equal(fiscoDen.status, 503, `fisco GET with SELECT revoked must be 503, got ${fiscoDen.status}`);
    assert.equal(fiscoDenBody.reason, "permission_denied", `expected reason=permission_denied, got ${JSON.stringify(fiscoDenBody)}`);

    // (b) FISCO fallo TRANSITORIO real: con SELECT concedido, se bloquea la
    // tabla fisco_alert_config (ACCESS EXCLUSIVE por superusuario) y se
    // termina el backend bloqueado de la app → SQLSTATE 57P01 → la ruta debe
    // responder 503 reason="transient" sanitizado (≠ schema_missing,
    // ≠ permission_denied); al recuperarse responde 200.
    await c.query("GRANT SELECT ON fisco_alert_config, fisco_sync_history TO fase2ro");
    const fiscoOk = await fetch(`${base}/api/fisco/alerts/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    step("fisco_regranted", { status: fiscoOk.status });
    assert.equal(fiscoOk.status, 200, `fisco GET after re-grant must be 200, got ${fiscoOk.status}`);
    await c.query("BEGIN");
    await c.query("LOCK TABLE fisco_alert_config IN ACCESS EXCLUSIVE MODE");
    const fiscoTrProm = fetch(`${base}/api/fisco/alerts/config`, { headers: auth, signal: AbortSignal.timeout(30000) });
    let blockedPid = null;
    for (let i = 0; i < 100 && !blockedPid; i++) {
      const r = await q(`SELECT pid FROM pg_locks WHERE relation='fisco_alert_config'::regclass AND NOT granted AND pid<>pg_backend_pid()`);
      if (r.length) blockedPid = r[0].pid; else await sleep(100);
    }
    assert.ok(blockedPid, "app backend blocked on fisco_alert_config lock not found (transient scenario not provoked)");
    await q("SELECT pg_terminate_backend($1)", [blockedPid]); // → 57P01 real en la app
    const fiscoTr = await fiscoTrProm;
    const fiscoTrBody = await fiscoTr.clone().json().catch(() => ({}));
    await c.query("ROLLBACK"); // libera el lock
    step("fisco_transient", { status: fiscoTr.status, body: fiscoTrBody });
    assert.equal(fiscoTr.status, 503, `fisco GET under terminated backend must be 503, got ${fiscoTr.status}`);
    assert.equal(fiscoTrBody.reason, "transient", `expected reason=transient, got ${JSON.stringify(fiscoTrBody)}`);
    const fiscoRec = await fetch(`${base}/api/fisco/alerts/config`, { headers: auth, signal: AbortSignal.timeout(15000) });
    step("fisco_recovered", { status: fiscoRec.status });
    assert.equal(fiscoRec.status, 200, `fisco GET after transient recovery must be 200, got ${fiscoRec.status}`);

    // Cero escrituras residuales: tablas de config siguen vacías, grid solo la
    // fila fixture (id=42, mismo xmin — la app no la reescribió), secuencias intactas.
    const cfgCounts = await q(`SELECT (SELECT count(*)::int FROM bot_config) b, (SELECT count(*)::int FROM trading_engine_controls) t, (SELECT count(*)::int FROM institutional_dca_config) i, (SELECT count(*)::int FROM grid_isolated_configs) g`);
    const gridXminPost = (await q("SELECT xmin::text x FROM grid_isolated_configs WHERE id=42"))[0]?.x ?? null;
    const cfgSeqsPost = await q(`SELECT sequencename s, last_value::text v FROM pg_sequences WHERE schemaname='public' AND sequencename IN (${CFG_SEQS}) ORDER BY 1`);
    step("config_no_residual_writes", { counts: cfgCounts[0], grid_xmin_unchanged: gridXminPost === gridXmin, seqs_unchanged: JSON.stringify(cfgSeqsPre) === JSON.stringify(cfgSeqsPost) });
    assert.deepEqual(cfgCounts[0], { b: 0, t: 0, i: 0, g: 1 }, `safe profile must not write config rows: ${JSON.stringify(cfgCounts[0])}`);
    assert.equal(gridXminPost, gridXmin, `grid config row must not be rewritten by the app (xmin ${gridXmin} → ${gridXminPost})`);
    assert.equal(JSON.stringify(cfgSeqsPre), JSON.stringify(cfgSeqsPost), "config sequences must not advance (incl. grid_isolated_configs_id_seq)");
    killApp(app); await sleep(4000); appExit = null;
    // Restaurar fixtures EXACTOS para los boots siguientes (filas originales,
    // mismos ids — la invariancia tras restaurar debe ser total).
    await c.query("GRANT SELECT ON fisco_alert_config, fisco_sync_history TO fase2ro");
    await c.query("INSERT INTO bot_config SELECT * FROM bak_botcfg");
    await c.query("INSERT INTO trading_engine_controls SELECT * FROM bak_tec");
    await c.query("INSERT INTO institutional_dca_config SELECT * FROM bak_idc");
    await c.query("DELETE FROM grid_isolated_configs"); // la fila 42 era fixture del ensayo
    step("config_restored", {});
    const postRestore = await snapshot();
    const dRestore = diffTables(pre, postRestore);
    step("invariance_boot2c", { diffs: dRestore });
    assert.equal(dRestore.length, 0, `tables changed during boot2c (config empty + fisco denied): ${dRestore}`);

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
    // En perfil normal los sinks de observabilidad SÍ escriben (comportamiento
    // intacto fuera del perfil) — la invarianza exigible es la patrimonial.
    const d3 = diffTables(pre, post3, PATRIMONIAL, true);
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
    const d4 = diffTables(pre, post4, PATRIMONIAL, true);
    const st4 = await q("SELECT execution_status s, count(*)::int n FROM institutional_dca_orders GROUP BY 1 ORDER BY 1");
    step("reconcile_init_unverifiable_invariance", { diffs: d4, states: st4 });
    assert.equal(d4.length, 0, `initialized-but-unverifiable venue changed tables: ${d4}`);
    for (const [k, v] of Object.entries(expect))
      assert.equal(st4.find(r => r.s === k)?.n ?? 0, v, `state ${k} must have ${v} rows after init-but-unverifiable reconcile`);

    // ===== BOOT 5 — fallo Telegram contenido (orden 7992700121 §A.3) =====
    // Dependencia sintética: token/chat ficticios + netblock (polling_error
    // reales contenidos) + NEXA_QA_TELEGRAM_FAULT emite 'error' (FatalError —
    // el evento sin handler que tumba el proceso en node-telegram-bot-api).
    // Contrato: proceso VIVO, marcador de contención, servicio degradado.
    killApp(app); await sleep(4000); appExit = null;
    app = spawnApp({ NEXA_SAFE_PROFILE: "", DOCKER_ENV: "true", NEXA_QA_TELEGRAM_FAULT: "1" });
    app.on("exit", c2 => { appExit = c2; });
    const h5 = await waitHealth(120000);
    await sleep(6000); // ventana para el 'error' sintético (emit a ~800ms)
    const log5 = fs.readFileSync(APPLOG, "utf8");
    const errContained = /bot 'error' event contenido/.test(log5);
    const uncaught = /Uncaught|unhandled 'error'|throw err;.*EventEmitter/i.test(log5);
    const healthAfterFault = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(10000) }).then(r => r.ok).catch(() => false);
    step("telegram_fault_contained", { healthy: h5, err_contained: errContained, uncaught, app_exit: appExit, health_after_fault: healthAfterFault });
    assert.equal(h5, true, "normal boot with telegram fault must reach health");
    assert.ok(errContained, "synthetic telegram 'error' must be contained by guard");
    assert.equal(uncaught, false, "no unhandled 'error' crash allowed");
    assert.equal(appExit, null, `app must stay alive after telegram fault, exit=${appExit}`);
    assert.equal(healthAfterFault, true, "health must keep serving after telegram fault");

    // ===== Seguridad: intentos medidos SIEMPRE =====
    const nbExists = fs.existsSync(NBFILE);
    const nbHits = nbExists ? fs.readFileSync(NBFILE, "utf8").trim().split("\n").filter(l => l && !l.includes("armed netblock-preload")).length : null;
    const logAll = fs.readFileSync(APPLOG, "utf8");
    const orderLines = logAll.split("\n").filter(l => /placeOrder|addOrder|submitted|reemit|adopt/i.test(l) && !/shadow|dry|synthetic|namedstatements/i.test(l));
    const intentsPost = (await q("SELECT count(*)::int n FROM order_intents"))[0].n;
    // Dos contadores separados: los intentos de los boots SAFE deben ser 0
    // (medidos arriba); los del perfil NORMAL (boot3+) son los esperados del
    // venue inalcanzable — documentados, nunca imputados al perfil seguro.
    report.venue_attempts = { ...(report.venue_attempts || {}), normal_boots: nbHits === null ? null : nbHits - (report.venue_attempts?.safe_boots ?? 0), total_measured: nbHits };
    step("safety", { order_log: orderLines.length, venue_attempts_measured: nbHits, venue_attempts: report.venue_attempts, intents: intentsPost, boot3_healthy: h3 });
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
