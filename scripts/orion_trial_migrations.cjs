// Ensayo de migraciones ORIÓN sobre PG embebido desechable (sin producción).
// Aplica la cadena pendiente en orden, registra SHA256 del SQL y estado post.
const EmbeddedPostgres = require("embedded-postgres").default;
const { Client } = require("pg");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const PRE = [
  "db/migrations/015_fisco_tables.sql",
  "db/migrations/019_institutional_dca.sql",
  "db/migrations/021_idca_dynamic_tp.sql",
  "db/migrations/033_idca_exit_instructions.sql",
  "db/migrations/038_idca_execution_traceability.sql",
  "db/migrations/042_idca_order_fee_tracking.sql",
];
const CHAIN = [
  "db/migrations/095_nexa_auth_v2.sql",
  "db/migrations/096_nexa_idempotency.sql",
  "migrations/add_orion_notifications.sql",
  "db/migrations/097_orion_notification_domain_outbox.sql",
  "db/migrations/098_idca_cycle_trace.sql",
];

(async () => {
  const port = 36100 + (process.pid % 1000);
  const dir = path.join(os.tmpdir(), `orion-trial-mig-${process.pid}-${Date.now()}`);
  const pg = new EmbeddedPostgres({
    databaseDir: dir, port, user: "trialorion", password: "trialorion",
    persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "timezone=UTC"],
  });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: "127.0.0.1", port, user: "trialorion", password: "trialorion", database: "postgres" });
  await c.connect();
  const report = [];
  try {
    for (const f of PRE) {
      const sqlText = fs.readFileSync(f, "utf8");
      const sha = crypto.createHash("sha256").update(sqlText).digest("hex");
      try {
        await c.query("BEGIN"); await c.query(sqlText); await c.query("COMMIT");
        report.push({ file: f, sha256: sha, status: "applied", phase: "precondition" });
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        report.push({ file: f, sha256: sha, status: "error", phase: "precondition", message: String(e && e.message).slice(0, 300) });
      }
    }
    for (const f of CHAIN) {
      const sqlText = fs.readFileSync(f, "utf8");
      const sha = crypto.createHash("sha256").update(sqlText).digest("hex");
      try {
        await c.query("BEGIN");
        await c.query(sqlText);
        await c.query("COMMIT");
        report.push({ file: f, sha256: sha, status: "applied" });
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        report.push({ file: f, sha256: sha, status: "error", message: String(e && e.message).slice(0, 500) });
      }
    }
    const tables = await c.query(`select table_name from information_schema.tables where table_schema='public' order by 1`);
    const trigs = await c.query(`select trigger_name, event_object_table from information_schema.triggers order by 1`);
    const cols = await c.query(`select table_name, column_name from information_schema.columns where table_schema='public' and (table_name like 'orion%' or table_name like 'nexa%' or table_name like 'idca_cycle_trace%') order by 1,2`);
    console.log(JSON.stringify({
      applied: report.filter(r => r.status === "applied").length,
      errors: report.filter(r => r.status === "error").length,
      report, tables: tables.rows.map(r => r.table_name), triggers: trigs.rows, columns: cols.rows,
    }, null, 2));
  } finally {
    await c.end().catch(() => {});
    await pg.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error("FATAL", e); process.exit(1); });
