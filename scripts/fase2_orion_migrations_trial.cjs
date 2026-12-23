// FASE 2 — validación de la cadena de migraciones ORIÓN en PG16.11 desechable
// (orden 7985428518 §1.4). Cadena explícita:
//   migrations/add_orion_notifications.sql
//   → db/migrations/097_orion_notification_domain_outbox.sql
//   → db/migrations/104_orion_domain_events_claim.sql
// Escenarios: (A) aplicación desde tablas ausentes con postcondiciones
// exactas; (B) reejecución idempotente; (C) esquema parcial/incompatible =>
// la comprobación de postcondiciones DEBE abortar (nunca reparar); (D) 097
// sin prerrequisitos => fallo + rollback sin estado parcial.
// Sin emisión/replay ni DML patrimonial. Fail-closed: assert => exit!=0.
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const assert = require("assert/strict");

const PG16_MODULES = process.env.FASE1_PG16_MODULES || path.resolve(os.homedir(), "fase1-pg16", "node_modules");
let EP = null;
const loadEP = () => (EP ||= (() => { const m = require(path.join(PG16_MODULES, "embedded-postgres", "dist", "index.js")); return m.default || m; })());
let _Client = null;
const Client = new Proxy(function () {}, { construct: (t, a) => new (_Client ||= (() => { try { return require("pg").Client; } catch { return require(path.join(PG16_MODULES, "pg")).Client; } })())(...a) });
const EmbeddedPostgres = new Proxy(function () {}, { construct: (t, a) => new (loadEP())(...a) });

const REPORT = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE2/fase2_orion_migrations_trial.json");
const CHAIN = [
  "migrations/add_orion_notifications.sql",
  "db/migrations/097_orion_notification_domain_outbox.sql",
  "db/migrations/104_orion_domain_events_claim.sql",
];
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const report = { started: new Date().toISOString(), chain: CHAIN.map(f => ({ file: f, sha256: sha(f) })), steps: [], failures: [] };
const step = (n, d) => { report.steps.push({ name: n, ...d }); console.log("STEP", n, JSON.stringify(d).slice(0, 400)); };

// Esquema representativo sanitizado mínimo: solo las columnas que los triggers
// de 097 referencian. Nada de datos patrimoniales.
const REPRESENTATIVE_SCHEMA = `
CREATE TABLE institutional_dca_orders (
  id BIGSERIAL PRIMARY KEY,
  cycle_id BIGINT,
  pair TEXT, side TEXT, order_type TEXT, mode TEXT,
  execution_status TEXT, voided_at TIMESTAMPTZ, executed_at TIMESTAMPTZ
);
CREATE TABLE institutional_dca_cycles (
  id BIGSERIAL PRIMARY KEY, pair TEXT, mode TEXT, status TEXT,
  closed_at TIMESTAMPTZ, total_quantity NUMERIC, realized_pnl_usd NUMERIC,
  close_reason TEXT
);
CREATE TABLE fisco_operations (
  id BIGSERIAL PRIMARY KEY, op_type TEXT, asset TEXT, exchange TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ DEFAULT now());
`;

// Postcondiciones exactas tras la cadena completa.
const POSTCONDITIONS = [
  ["table", "orion_notifications", "SELECT count(*)::int n FROM information_schema.tables WHERE table_name='orion_notifications'"],
  ["table", "orion_push_subscriptions", "SELECT count(*)::int n FROM information_schema.tables WHERE table_name='orion_push_subscriptions'"],
  ["table", "orion_notification_state", "SELECT count(*)::int n FROM information_schema.tables WHERE table_name='orion_notification_state'"],
  ["table", "orion_domain_events", "SELECT count(*)::int n FROM information_schema.tables WHERE table_name='orion_domain_events'"],
  ["table", "orion_notification_deliveries", "SELECT count(*)::int n FROM information_schema.tables WHERE table_name='orion_notification_deliveries'"],
  ["table", "orion_push_preferences", "SELECT count(*)::int n FROM information_schema.tables WHERE table_name='orion_push_preferences'"],
  ["column", "orion_notifications.event_key", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_notifications' AND column_name='event_key'"],
  ["column", "orion_domain_events.claimed_by", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_domain_events' AND column_name='claimed_by'"],
  ["column", "orion_domain_events.consumed_at", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_domain_events' AND column_name='consumed_at'"],
  ["column", "orion_notification_deliveries.claimed_by", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_notification_deliveries' AND column_name='claimed_by'"],
  ["column", "orion_notification_deliveries.claimed_at", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_notification_deliveries' AND column_name='claimed_at'"],
  ["index", "orion_notifications_push_pending_idx", "SELECT count(*)::int n FROM pg_indexes WHERE indexname='orion_notifications_push_pending_idx'"],
  ["index", "orion_domain_events_pending_idx", "SELECT count(*)::int n FROM pg_indexes WHERE indexname='orion_domain_events_pending_idx'"],
  ["index", "orion_deliveries_pending_idx", "SELECT count(*)::int n FROM pg_indexes WHERE indexname='orion_deliveries_pending_idx'"],
  ["trigger", "orion_order_filled_outbox@institutional_dca_orders", "SELECT count(*)::int n FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE t.tgname='orion_order_filled_outbox' AND c.relname='institutional_dca_orders' AND NOT t.tgisinternal"],
  ["trigger", "orion_cycle_closed_outbox@institutional_dca_cycles", "SELECT count(*)::int n FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE t.tgname='orion_cycle_closed_outbox' AND c.relname='institutional_dca_cycles' AND NOT t.tgisinternal"],
  ["trigger", "orion_fisco_persisted_outbox@fisco_operations", "SELECT count(*)::int n FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE t.tgname='orion_fisco_persisted_outbox' AND c.relname='fisco_operations' AND NOT t.tgisinternal"],
  ["function", "orion_emit_order_filled_event", "SELECT count(*)::int n FROM pg_proc WHERE proname='orion_emit_order_filled_event'"],
  ["function", "orion_emit_cycle_closed_event", "SELECT count(*)::int n FROM pg_proc WHERE proname='orion_emit_cycle_closed_event'"],
  ["function", "orion_emit_fisco_persisted_event", "SELECT count(*)::int n FROM pg_proc WHERE proname='orion_emit_fisco_persisted_event'"],
  ["type_check", "orion_notifications.id=bigint", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_notifications' AND column_name='id' AND data_type='bigint'"],
  ["type_check", "orion_domain_events.id=bigint", "SELECT count(*)::int n FROM information_schema.columns WHERE table_name='orion_domain_events' AND column_name='id' AND data_type='bigint'"],
];

const mid = f => path.basename(f).replace(/\.sql$/, "");

const EXT = process.env.FASE1_EXTERNAL_DATABASE_URL || "";
async function freshClient(port, db = "postgres") {
  const c = EXT
    ? new Client({ connectionString: EXT.replace(/\/[^/]+$/, "/" + db) })
    : new Client({ host: "127.0.0.1", port, user: "fase2", password: "fase2", database: db });
  c.on("error", () => {});
  await c.connect();
  return c;
}

async function applyChain(c, label) {
  const q = async s => (await c.query(s)).rows;
  await c.query("SET client_min_messages=warning");
  for (const f of CHAIN) {
    await c.query("BEGIN");
    try {
      await c.query(fs.readFileSync(f, "utf8"));
      await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), sha(f)]);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw new Error(`${label}: migration ${mid(f)} failed+rolled-back: ${e.message}`);
    }
  }
  // Postcondiciones EXACTAS — discrepancia => abortar, jamás reparar.
  const missing = [];
  for (const [kind, name, sql] of POSTCONDITIONS)
    if ((await q(sql))[0].n !== 1) missing.push(`${kind}:${name}`);
  assert.equal(missing.length, 0, `${label}: postcondition failures: ${missing.join(",")}`);
  // Cero emisión/replay: ninguna tabla de dominio puede contener filas.
  const dom = ["orion_domain_events", "orion_notifications", "orion_notification_deliveries", "orion_push_subscriptions", "orion_push_preferences", "orion_notification_state"];
  for (const t of dom) assert.equal((await q(`SELECT count(*)::int n FROM ${t}`))[0].n, 0, `${label}: ${t} must be empty (no emission/replay)`);
  // Cero DML patrimonial: ningún fichero de la cadena puede contener DML a nivel
  // de sentencia (los INSERT dentro de cuerpos $$ de triggers NO se ejecutan en
  // migración — son emisión en runtime, fuera de este ensayo).
  const stripDollarBodies = s => s.replace(/\$\$[\s\S]*?\$\$/g, "");
  for (const f of CHAIN)
    assert.ok(!/^\s*(INSERT|UPDATE|DELETE|MERGE|TRUNCATE)\s/im.test(stripDollarBodies(fs.readFileSync(f, "utf8"))), `${f} must be DDL-only`);
}

async function main() {
  const port = 38900 + (process.pid % 120);
  const pgDir = path.join(os.tmpdir(), `fase2orion-${process.pid}`);
  let pg = null;
  if (!EXT) {
    pg = new EmbeddedPostgres({ databaseDir: pgDir, port, user: "fase2", password: "fase2", persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "timezone=UTC"] });
    await pg.initialise(); await pg.start();
  }
  try {
    const probe = await freshClient(port);
    if (!EXT) assert.match((await probe.query("SHOW server_version")).rows[0].server_version, /^16\.11/, "PG16.11 required");
    for (const d of ["orion_a", "orion_c", "orion_d"]) await probe.query(`DROP DATABASE IF EXISTS ${d}`);
    assert.match((await probe.query("SHOW server_version")).rows[0].server_version, /^16\.11/, "PG16.11 required");

    // ===== A: aplicación desde tablas ausentes =====
    await probe.query("CREATE DATABASE orion_a");
    let c = await freshClient(port, "orion_a");
    await c.query(REPRESENTATIVE_SCHEMA);
    await applyChain(c, "A_clean");
    step("A_clean_apply", { postconditions: POSTCONDITIONS.length, ok: true });

    // ===== B: reejecución idempotente =====
    await applyChain(c, "B_idempotent");
    const marks = (await c.query("SELECT id FROM schema_migrations WHERE id LIKE '%orion%' OR id LIKE '104%' ORDER BY 1")).rows.map(r => r.id);
    step("B_idempotent_rerun", { ok: true, marks });
    await c.end();

    // ===== C: esquema parcial/incompatible => postcondición aborta =====
    await probe.query("CREATE DATABASE orion_c");
    c = await freshClient(port, "orion_c");
    await c.query(REPRESENTATIVE_SCHEMA);
    // orion_notifications preexistente con tipo incompatible (id INTEGER, sin event_key)
    await c.query(`CREATE TABLE orion_notifications (id INTEGER PRIMARY KEY, kind TEXT)`);
    let aborted = null;
    try { await applyChain(c, "C_incompatible"); } catch (e) { aborted = e.message; }
    step("C_incompatible_abort", { aborted });
    // Aborto válido por cualquiera de las dos vías fail-closed: la propia
    // migración falla en txn (índice sobre columna ausente) o las
    // postcondiciones detectan la discrepancia. Nunca reparación silenciosa.
    assert.ok(aborted && /postcondition failures|failed\+rolled-back/.test(aborted),
      "incompatible preexisting schema MUST abort (migration error or postconditions)");
    await c.end();

    // ===== D: 097 sin prerrequisitos => fallo + rollback limpio =====
    await probe.query("CREATE DATABASE orion_d");
    c = await freshClient(port, "orion_d");
    await c.query(REPRESENTATIVE_SCHEMA);
    let dErr = null;
    await c.query("BEGIN");
    try {
      await c.query(fs.readFileSync(CHAIN[1], "utf8"));
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK"); dErr = e.message; }
    step("D_missing_prereq", { error: dErr });
    assert.ok(dErr && /orion_notifications|does not exist/.test(dErr), "097 without prereqs must fail");
    const leftover = (await c.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_name IN ('orion_domain_events','orion_notification_deliveries','orion_push_preferences')")).rows[0].n;
    assert.equal(leftover, 0, `rollback must leave zero 097 objects, found ${leftover}`);
    step("D_rollback_clean", { leftover });
    await c.end();
    await probe.end();

    report.finished = new Date().toISOString();
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    console.log("ORION_MIGRATIONS_TRIAL PASS —", report.steps.length, "steps,", REPORT);
  } finally {
    if (EXT) {
      try {
        const cl = await freshClient(port);
        for (const d of ["orion_a", "orion_c", "orion_d"]) await cl.query(`DROP DATABASE IF EXISTS ${d}`);
        await cl.end();
      } catch {}
    }
    if (pg) await pg.stop();
  }
}

main().catch(e => {
  report.failures.push(String(e.stack || e));
  try { fs.mkdirSync(path.dirname(REPORT), { recursive: true }); fs.writeFileSync(REPORT, JSON.stringify(report, null, 2)); } catch {}
  console.error("ORION_MIGRATIONS_TRIAL FAIL:", e.message);
  process.exit(1);
});
