-- CANDIDATE MIGRATION (TANGO P0, apartado 4) — NOT APPLIED TO ANY OPERATIONAL DATABASE.
-- Lives outside db/migrations on purpose so no migration runner picks it up.
-- Durable writer provenance + fill-level evidence linkage for IDCA accounting
-- order rows: enables exact mixed-partial-fill resolution and adoption audits.
-- Tested only on disposable PGlite / embedded PostgreSQL.
ALTER TABLE institutional_dca_orders ADD COLUMN IF NOT EXISTS fill_ids_json TEXT;
ALTER TABLE institutional_dca_orders ADD COLUMN IF NOT EXISTS accounting_writer TEXT;
CREATE INDEX IF NOT EXISTS idx_idca_orders_writer ON institutional_dca_orders (accounting_writer);
