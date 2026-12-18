-- Migration 097: ORIÓN notification domain outbox.
-- Causal event log for persisted bot transitions. This prevents an older order
-- which becomes filled later from being skipped by an ID-only watermark.

CREATE TABLE IF NOT EXISTS orion_domain_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('order_filled','cycle_closed','fiscal_persisted')),
  aggregate_id TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orion_domain_events_id_idx ON orion_domain_events (id);
CREATE INDEX IF NOT EXISTS orion_domain_events_type_idx ON orion_domain_events (event_type, id);

CREATE OR REPLACE FUNCTION orion_emit_order_filled_event()
RETURNS trigger AS $$
BEGIN
  IF NEW.execution_status = 'filled'
     AND NEW.voided_at IS NULL
     AND (TG_OP = 'INSERT' OR OLD.execution_status IS DISTINCT FROM 'filled' OR OLD.voided_at IS DISTINCT FROM NEW.voided_at) THEN
    INSERT INTO orion_domain_events (event_type, aggregate_id, payload)
    VALUES (
      'order_filled',
      NEW.id::text,
      jsonb_build_object(
        'orderId', NEW.id,
        'cycleId', NEW.cycle_id,
        'side', NEW.side,
        'orderType', NEW.order_type,
        'mode', NEW.mode,
        'executedAt', NEW.executed_at
      )
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orion_order_filled_outbox ON institutional_dca_orders;
CREATE TRIGGER orion_order_filled_outbox
AFTER INSERT OR UPDATE OF execution_status, voided_at ON institutional_dca_orders
FOR EACH ROW EXECUTE FUNCTION orion_emit_order_filled_event();

CREATE OR REPLACE FUNCTION orion_emit_cycle_closed_event()
RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'closed'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'closed' OR OLD.closed_at IS DISTINCT FROM NEW.closed_at
          OR OLD.total_quantity IS DISTINCT FROM NEW.total_quantity OR OLD.realized_pnl_usd IS DISTINCT FROM NEW.realized_pnl_usd
          OR OLD.close_reason IS DISTINCT FROM NEW.close_reason) THEN
    INSERT INTO orion_domain_events (event_type, aggregate_id, payload)
    VALUES (
      'cycle_closed',
      NEW.id::text,
      jsonb_build_object('cycleId', NEW.id, 'pair', NEW.pair, 'mode', NEW.mode, 'closedAt', NEW.closed_at)
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orion_cycle_closed_outbox ON institutional_dca_cycles;
CREATE TRIGGER orion_cycle_closed_outbox
AFTER INSERT OR UPDATE OF status, closed_at, total_quantity, realized_pnl_usd, close_reason ON institutional_dca_cycles
FOR EACH ROW EXECUTE FUNCTION orion_emit_cycle_closed_event();

CREATE OR REPLACE FUNCTION orion_emit_fisco_persisted_event()
RETURNS trigger AS $$
BEGIN
  INSERT INTO orion_domain_events (event_type, aggregate_id, payload)
  VALUES (
    'fiscal_persisted',
    NEW.id::text,
    jsonb_build_object('operationId', NEW.id, 'opType', NEW.op_type, 'asset', NEW.asset, 'exchange', NEW.exchange, 'createdAt', NEW.created_at)
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orion_fisco_persisted_outbox ON fisco_operations;
CREATE TRIGGER orion_fisco_persisted_outbox
AFTER INSERT ON fisco_operations
FOR EACH ROW EXECUTE FUNCTION orion_emit_fisco_persisted_event();

-- Entrega durable por aviso y dispositivo. El estado global del aviso nunca se
-- marca enviado mientras queden entregas pendientes para dispositivos activos.
CREATE TABLE IF NOT EXISTS orion_notification_deliveries (
  id BIGSERIAL PRIMARY KEY,
  notification_id BIGINT NOT NULL REFERENCES orion_notifications(id) ON DELETE CASCADE,
  subscription_id BIGINT NOT NULL REFERENCES orion_push_subscriptions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','disabled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (notification_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS orion_deliveries_pending_idx
ON orion_notification_deliveries (id)
WHERE status IN ('pending','sending');

-- Preferencias autenticadas por dispositivo para los cuatro tipos de aviso.
CREATE TABLE IF NOT EXISTS orion_push_preferences (
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('apertura','cierre','oportunidad','fiscal')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, kind)
);
