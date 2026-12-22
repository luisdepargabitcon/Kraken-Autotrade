// fase2_seed_db.cjs — siembra el esquema staging + migraciones pendientes en
// una PG externa (Caso B del gate v3: la imagen real arranca con perfil seguro
// donde migrate.ts se omite por diseño; staging real ya tendría esquema).
// Mantener PENDING sincronizado con fase2_safe_boot_trial.cjs.
// Uso: FASE1_EXTERNAL_DATABASE_URL=postgres://... node scripts/fase2_seed_db.cjs
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Client } = require("pg");

const SCHEMA = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE1/staging_schema_sanitized.sql");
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
  "db/migrations/105_idca_execution_traceability_schema.sql",
];

async function main() {
  const url = process.env.FASE1_EXTERNAL_DATABASE_URL;
  if (!url) { console.error("FASE1_EXTERNAL_DATABASE_URL requerida"); process.exit(1); }
  const c = new Client({ connectionString: url });
  await c.connect();
  await c.query("SET client_min_messages=warning");
  await c.query(fs.readFileSync(SCHEMA, "utf8"));
  await c.query("SET search_path TO public, pg_catalog");
  for (const f of PENDING) {
    await c.query("BEGIN");
    try {
      await c.query(fs.readFileSync(f, "utf8"));
      await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [mid(f), sha(f)]);
      await c.query("COMMIT");
      console.log("applied", mid(f));
    } catch (e) { await c.query("ROLLBACK"); throw new Error(`${mid(f)}: ${e.message}`); }
  }
  await c.end();
  console.log("SEED_DONE");
}
main().catch(e => { console.error("SEED_FAIL", e.message); process.exit(1); });
