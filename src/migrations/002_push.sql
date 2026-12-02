-- Notificaciones web (push) al celular del chofer, sin WhatsApp ni servicios pagos.
-- Las claves VAPID se generan solas la primera vez y quedan guardadas acá.
ALTER TABLE settings ADD COLUMN vapid_public text, ADD COLUMN vapid_private text;

CREATE TABLE push_subscriptions (
  id          serial PRIMARY KEY,
  endpoint    text NOT NULL UNIQUE,
  keys        jsonb NOT NULL,
  device      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz
);
