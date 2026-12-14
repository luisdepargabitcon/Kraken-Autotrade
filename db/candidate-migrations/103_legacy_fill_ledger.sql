-- Candidata 103 — ledger durable de aplicación de fills para órdenes LEGACY.
-- Cierra la raíz de los invariantes I2/I4/I7: sin registro durable por orden/fill,
-- la idempotencia exactamente-una-vez es imposible tras reinicio o bajo concurrencia
-- (diagnóstico #29 comment-7601096888, reproducciones INV-B1/B2/C1/C2).
--
-- Diseño (AUDITORIAS/TANGO_7457906744/DISENO-FUNDACIONAL-103.md):
--  * Ámbito por ORDEN (client_order_id), no por position_id: ventas legítimas sin
--    posición y posiciones eliminadas conservan evidencia. Sin FK cascade.
--  * Fills atómicos: una fila por fill_id real del venue — UNIQUE rechaza replay.
--  * Representaciones acumulativas (getOrder reporta TOTALES): una fila cursor
--    '__cumulative__' por orden con high-water mark; el delta aplicable se calcula
--    contra lo persistido, jamás contra memoria del proceso. delta_seq es el
--    ordinal durable de deltas — materializa trades por delta exactamente-una-vez.
--  * fee NULL permitido con fee_quality explícita — prohibido fabricar fees.
-- Aditiva pura: no altera tablas ni datos existentes. Tras uso, preservar ledger:
-- suspender consumidores y reconciliar hacia delante; jamás DROP TABLE ni replay ciego.

CREATE TABLE IF NOT EXISTS legacy_fill_ledger (
  id                SERIAL PRIMARY KEY,
  engine_owner      TEXT NOT NULL DEFAULT 'LEGACY_NORMAL',
  client_order_id   TEXT NOT NULL,
  venue_order_id    TEXT,
  exchange          TEXT NOT NULL,
  pair              TEXT NOT NULL,
  side              TEXT NOT NULL,
  fill_kind         TEXT NOT NULL DEFAULT 'atomic',
  fill_id           TEXT NOT NULL,
  amount_base       NUMERIC(18,8) NOT NULL,
  cost_quote        NUMERIC(18,8) NOT NULL,
  fee_quote         NUMERIC(18,8),
  fee_quality       TEXT NOT NULL DEFAULT 'unknown',
  cumulative_total  NUMERIC(18,8),
  delta_seq         INTEGER NOT NULL DEFAULT 0,
  finalization_state TEXT,
  callback_delivered_at TIMESTAMP,
  terminal_status   TEXT,
  execution_mode    TEXT,
  position_id       INTEGER,
  trade_id          INTEGER,
  intent_id         INTEGER,
  applied_at        TIMESTAMP NOT NULL DEFAULT now(),
  CONSTRAINT legacy_fill_ledger_uq UNIQUE (client_order_id, fill_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS legacy_fill_ledger_venue_execution_uq
  ON legacy_fill_ledger (exchange, fill_id) WHERE fill_kind = 'atomic';

CREATE INDEX IF NOT EXISTS legacy_fill_ledger_owner_idx
  ON legacy_fill_ledger (engine_owner, exchange, pair);

CREATE INDEX IF NOT EXISTS legacy_fill_ledger_venue_order_idx
  ON legacy_fill_ledger (venue_order_id);
