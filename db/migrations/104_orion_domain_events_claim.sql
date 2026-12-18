-- Migration 104 (ensayo aditivo, rama integral): consumo durable por evento del
-- outbox ORIÓN. Un BIGSERIAL se asigna en INSERT dentro de la transacción, no en
-- commit: un cursor numérico (id > watermark) pierde eventos cuya transacción
-- confirma tarde. Solución: estado/ack por evento + claims con lease — ningún
-- evento visible queda fuera aunque su id sea anterior a otro ya procesado.

ALTER TABLE orion_domain_events
  ADD COLUMN IF NOT EXISTS claimed_by TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS consumed_by TEXT;

-- Eventos pendientes de consumo (ni consumidos ni reclamados bajo lease vigente).
CREATE INDEX IF NOT EXISTS orion_domain_events_pending_idx
  ON orion_domain_events (id)
  WHERE consumed_at IS NULL;

-- Propiedad del lease en entregas push: solo el despachador que reclamó el
-- trabajo puede completarlo/fallarlo/reencolarlo — un worker obsoleto no puede
-- tocar entregas ajenas reclamadas tras la expiración del lease.
ALTER TABLE orion_notification_deliveries
  ADD COLUMN IF NOT EXISTS claimed_by TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
