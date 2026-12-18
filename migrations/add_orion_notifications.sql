-- Migration: ORIÓN — notificaciones durables y suscripciones push.
-- Idempotente (IF NOT EXISTS). Solo lectura/escritura del propio servicio ORIÓN.

CREATE TABLE IF NOT EXISTS orion_notifications (
  id BIGSERIAL PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('apertura','cierre','oportunidad','fiscal')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  payload JSONB,
  seq BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  push_status TEXT NOT NULL DEFAULT 'pending' CHECK (push_status IN ('pending','sent','failed','disabled')),
  push_attempts INTEGER NOT NULL DEFAULT 0,
  push_last_error TEXT,
  push_sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orion_notifications_created_idx ON orion_notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS orion_notifications_push_pending_idx ON orion_notifications (push_status) WHERE push_status = 'pending';

CREATE TABLE IF NOT EXISTS orion_push_subscriptions (
  id BIGSERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  subscription JSONB NOT NULL,
  platform TEXT NOT NULL DEFAULT 'web',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orion_push_subs_device_idx ON orion_push_subscriptions (device_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS orion_notification_state (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
