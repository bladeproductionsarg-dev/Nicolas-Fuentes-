-- Cuenta de Mercado Pago del cliente conectada por OAuth ("Conectar Mercado Pago" en el panel).
-- Los tokens se guardan cifrados (AES-256-GCM con una clave derivada de SESSION_SECRET).
ALTER TABLE settings
  ADD COLUMN mp_user_id       text,
  ADD COLUMN mp_nickname      text,
  ADD COLUMN mp_access_token  text,
  ADD COLUMN mp_refresh_token text,
  ADD COLUMN mp_expires_at    timestamptz,
  ADD COLUMN mp_live          boolean,
  ADD COLUMN mp_connected_at  timestamptz;

CREATE TABLE oauth_states (
  state       text PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
