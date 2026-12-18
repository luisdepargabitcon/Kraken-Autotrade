// Ensayo de migraciones ORIÓN sobre PG embebido desechable (sin producción).
// Aplica la cadena pendiente en orden, registra SHA256 del SQL y estado post.
const EmbeddedPostgres = require("embedded-postgres").default;
const { Client } = require("pg");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

// Orden 7850007060 §III: cadena compatible completa — 007→019→020→033→038→042
// →087, 015/021, 086/088, 093/094 GRID, 095/096/098, 099→103 congeladas,
// tablas ORIÓN + 097 + delta aditivo 104. 091/092 excluidas (diferimiento
// R14–R16 explícito). 034 histórico NUNCA se ejecuta (destrucción).
const PRE = [
  "db/migrations/002_create_api_config.sql", // trades + bot_config (precond de 007_order_intents/086)
  "db/migrations/007_master_backups.sql",
  "db/migrations/007_order_intents.sql",
  "db/migrations/015_fisco_tables.sql",
  "db/migrations/019_institutional_dca.sql",
  "db/migrations/020_idca_human_messages.sql",
  "db/migrations/021_idca_dynamic_tp.sql",
  "db/migrations/033_idca_exit_instructions.sql",
  "db/migrations/038_idca_execution_traceability.sql",
  "db/migrations/042_idca_order_fee_tracking.sql",
  "db/migrations/086_spot_canonical_fields.sql",
  "db/migrations/087_spot_order_intents_provenance.sql",
  "db/migrations/088_spot_forward_twin.sql",
  "db/migrations/063_grid_isolated.sql", // grid_isolated_configs (precond de 093/094)
  "db/migrations/093_grid_v31_adaptive_trailing.sql",
  "db/migrations/094_grid_protective_taker_fallback.sql",
];
const CHAIN = [
  "db/migrations/095_nexa_auth_v2.sql",
  "db/migrations/096_nexa_idempotency.sql",
  "db/migrations/098_idca_cycle_trace.sql",
  // Congeladas candidatas — identidad verificada por blob git en el informe.
  "db/candidate-migrations/099_idca_accounting_adjustments.sql",
  "db/candidate-migrations/100_idca_writer_provenance.sql",
  "db/candidate-migrations/101_idca_adjustment_superseded.sql",
  "db/candidate-migrations/102_idca_order_money_scale.sql",
  "db/candidate-migrations/103_legacy_fill_ledger.sql",
  // ORIÓN: tablas → outbox causal 097 → delta aditivo claim/ack 104.
  "migrations/add_orion_notifications.sql",
  "db/migrations/097_orion_notification_domain_outbox.sql",
  "db/migrations/104_orion_domain_events_claim.sql",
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
