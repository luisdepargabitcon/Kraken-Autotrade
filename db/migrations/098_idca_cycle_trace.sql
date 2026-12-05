-- Nueva evidencia desde la instalación; no reconstruye extremos históricos.
-- Ejecutar antes del motor que escribe observaciones y del contrato ORIÓN que las lee.
CREATE TABLE IF NOT EXISTS idca_cycle_observations (
  cycle_id integer PRIMARY KEY REFERENCES institutional_dca_cycles(id),
  favorable jsonb,
  adverse jsonb,
  observed_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE institutional_dca_orders
  ADD COLUMN IF NOT EXISTS entry_source text;

COMMENT ON COLUMN institutional_dca_orders.entry_source IS
  'Solo compras nuevas confirmadas: trailing_buy, normal, plus o recovery; NULL significa no documentado.';
