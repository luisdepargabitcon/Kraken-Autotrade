-- Migration 105: IDCA Execution Traceability — garantía de esquema (DDL only)
-- Separación orden 7950403053 / 7951148759: contiene EXCLUSIVAMENTE las
-- sentencias DDL idempotentes de la histórica 038 (secciones 1-4 y comments).
-- El backfill histórico de 038 §5 (pending -> legacy_pre_hotfix con ventana
-- móvil NOW()-interval '1 day') queda EXCLUIDO del bootstrap para siempre:
-- cualquier reclasificación histórica futura será una operación explícita,
-- con rango fijo, evidencia inequívoca y autorización — nunca automática.

-- 1. Execution traceability fields on orders
ALTER TABLE institutional_dca_orders
ADD COLUMN IF NOT EXISTS execution_status TEXT DEFAULT 'pending',
ADD COLUMN IF NOT EXISTS intended_quantity DECIMAL(18,8),
ADD COLUMN IF NOT EXISTS intended_usd DECIMAL(18,2),
ADD COLUMN IF NOT EXISTS executed_quantity DECIMAL(18,8),
ADD COLUMN IF NOT EXISTS executed_usd DECIMAL(18,2),
ADD COLUMN IF NOT EXISTS avg_fill_price DECIMAL(18,8),
ADD COLUMN IF NOT EXISTS raw_exchange_response_json JSONB,
ADD COLUMN IF NOT EXISTS voided_reason TEXT,
ADD COLUMN IF NOT EXISTS voided_at TIMESTAMP,
ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMP,
ADD COLUMN IF NOT EXISTS size_adjusted BOOLEAN DEFAULT false,
ADD COLUMN IF NOT EXISTS original_intended_usd DECIMAL(18,2),
ADD COLUMN IF NOT EXISTS adjusted_usd DECIMAL(18,2),
ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
ADD COLUMN IF NOT EXISTS available_quote_before DECIMAL(18,2),
ADD COLUMN IF NOT EXISTS spendable_quote DECIMAL(18,2),
ADD COLUMN IF NOT EXISTS needs_verification_reason TEXT;

-- 2. Reconciliation fields on cycles
ALTER TABLE institutional_dca_cycles
ADD COLUMN IF NOT EXISTS reconciliation_status TEXT,
ADD COLUMN IF NOT EXISTS reconciliation_blocked_reason TEXT,
ADD COLUMN IF NOT EXISTS reconciliation_blocked_at TIMESTAMP,
ADD COLUMN IF NOT EXISTS needs_manual_review BOOLEAN DEFAULT false,
ADD COLUMN IF NOT EXISTS manual_review_reason TEXT;

-- 3. Index for execution status queries
CREATE INDEX IF NOT EXISTS idx_idca_orders_execution_status 
ON institutional_dca_orders (execution_status);

CREATE INDEX IF NOT EXISTS idx_idca_orders_idempotency 
ON institutional_dca_orders (idempotency_key) 
WHERE idempotency_key IS NOT NULL;

-- 4. Index for reconciliation queries
CREATE INDEX IF NOT EXISTS idx_idca_cycles_reconciliation_status 
ON institutional_dca_cycles (reconciliation_status) 
WHERE reconciliation_status IS NOT NULL;

COMMENT ON TABLE institutional_dca_orders IS 
'IDCA Orders with execution traceability (HOTFIX: requires confirmed fill before cycle update)';

COMMENT ON COLUMN institutional_dca_orders.execution_status IS 
'Status: pending, submitted, filled, partially_filled, rejected, canceled, failed, phantom_voided, verified, reconciled';
