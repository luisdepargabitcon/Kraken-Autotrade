-- CANDIDATE MIGRATION (TANGO P0) — NOT APPLIED TO ANY OPERATIONAL DATABASE.
-- Lives outside db/migrations on purpose so no migration runner picks it up.
-- Durable, idempotent ledger of late fee corrections and rebates for IDCA.
-- Tested only on disposable PGlite / embedded PostgreSQL.
CREATE TABLE IF NOT EXISTS institutional_dca_accounting_adjustments (
  id                 SERIAL PRIMARY KEY,
  evidence_id        TEXT NOT NULL UNIQUE,            -- venue event id: idempotency key
  cycle_id           INTEGER NOT NULL,
  order_id           INTEGER,                         -- accounting order row adjusted (NULL while unresolved)
  exchange_order_id  TEXT,
  client_order_id    TEXT,
  pair               TEXT NOT NULL,
  mode               TEXT NOT NULL,
  side               TEXT NOT NULL CHECK (side IN ('buy','sell')),
  adjustment_type    TEXT NOT NULL CHECK (adjustment_type IN ('late_fee','fee_correction','rebate')),
  fee_asset          TEXT NOT NULL,
  amount             DECIMAL(28,12) NOT NULL,         -- signed, in fee_asset: fee > 0, rebate < 0
  quote_amount_usd   DECIMAL(18,8),                   -- NULL = no verified conversion (never invented)
  base_qty_delta     DECIMAL(18,8),                   -- signed change of held base (base-asset fee < 0)
  evidence_status    TEXT NOT NULL CHECK (evidence_status IN ('confirmed','pending_conversion','pending_review')),
  pending_reason     TEXT,
  source             TEXT NOT NULL,
  evidence_json      JSONB,
  observed_at        TIMESTAMP,
  applied_at         TIMESTAMP,
  created_at         TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_idca_acc_adj_cycle ON institutional_dca_accounting_adjustments (cycle_id);
CREATE INDEX IF NOT EXISTS idx_idca_acc_adj_order ON institutional_dca_accounting_adjustments (order_id);
