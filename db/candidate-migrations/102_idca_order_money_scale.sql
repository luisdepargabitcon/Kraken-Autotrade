-- Candidata 102 — escala monetaria exacta en filas de orden IDCA.
-- La verificación exacta de evidencia venue (contraauditoría 7531516197) es
-- físicamente imposible con scale 2: fees reales como 0.225 USD se redondean
-- al almacenarse y jamás reproducen la evidencia. Ampliar la escala es una
-- operación SIN PÉRDIDA en PostgreSQL (widening). No altera decisiones de
-- estrategia: solo la precisión de almacenamiento de evidencia monetaria.
ALTER TABLE institutional_dca_orders
  ALTER COLUMN gross_value_usd TYPE numeric(18,8),
  ALTER COLUMN fees_usd       TYPE numeric(18,8),
  ALTER COLUMN slippage_usd   TYPE numeric(18,8),
  ALTER COLUMN net_value_usd  TYPE numeric(18,8),
  ALTER COLUMN executed_usd   TYPE numeric(18,8);
