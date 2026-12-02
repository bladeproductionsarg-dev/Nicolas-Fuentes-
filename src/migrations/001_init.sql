-- Esquema inicial de la app de reservas.
-- Un solo chofer y un solo vehículo: todos los viajes comparten una única agenda.

CREATE TABLE settings (
  id               int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  business_name    text NOT NULL DEFAULT 'Viajes Privados',
  business_phone   text,                      -- teléfono de contacto que ve el pasajero
  driver_phone     text,                      -- celular del chofer para avisos (E.164 sin +)
  rate_per_km      numeric(12,2) NOT NULL DEFAULT 1000 CHECK (rate_per_km > 0),
  margin_min       int NOT NULL DEFAULT 15 CHECK (margin_min >= 0),
  slot_step_min    int NOT NULL DEFAULT 60 CHECK (slot_step_min IN (15, 20, 30, 60)),
  min_notice_min   int NOT NULL DEFAULT 60 CHECK (min_notice_min >= 0),
  hold_min         int NOT NULL DEFAULT 15 CHECK (hold_min BETWEEN 5 AND 60),
  horizon_days     int NOT NULL DEFAULT 60 CHECK (horizon_days BETWEEN 1 AND 365),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Días y horarios habituales de trabajo (0 = domingo … 6 = sábado). Puede haber varias franjas por día.
CREATE TABLE weekly_hours (
  id          serial PRIMARY KEY,
  weekday     smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  CHECK (end_time > start_time)
);

-- Bloqueos puntuales de días completos o franjas.
CREATE TABLE blocks (
  id          serial PRIMARY KEY,
  period      tstzrange NOT NULL,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX blocks_period_idx ON blocks USING gist (period);

-- Cotizaciones calculadas en el servidor. La reserva copia estos valores,
-- así un cambio posterior de tarifa no modifica un viaje ya cotizado.
CREATE TABLE quotes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  origin_label    text NOT NULL,
  origin_lat      double precision NOT NULL,
  origin_lng      double precision NOT NULL,
  dest_label      text NOT NULL,
  dest_lat        double precision NOT NULL,
  dest_lng        double precision NOT NULL,
  distance_km     numeric(8,1) NOT NULL,
  duration_min    int NOT NULL,
  rate_per_km     numeric(12,2) NOT NULL,
  total_ars       numeric(14,2) NOT NULL,
  maps_provider   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL
);

CREATE TABLE bookings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE,
  access_token     text NOT NULL,
  source           text NOT NULL CHECK (source IN ('web', 'driver')),
  status           text NOT NULL CHECK (status IN ('hold', 'confirmed', 'expired', 'conflict', 'cancelled')),
  payment_status   text NOT NULL DEFAULT 'none'
                   CHECK (payment_status IN ('none', 'pending', 'approved', 'rejected', 'refunded', 'cash', 'paid_offline')),
  start_at         timestamptz NOT NULL,
  end_at           timestamptz NOT NULL,          -- llegada estimada
  occupied         tstzrange NOT NULL,            -- [salida, llegada + margen)
  hold_expires_at  timestamptz,
  passenger_name   text NOT NULL,
  passenger_phone  text NOT NULL,
  origin_label     text NOT NULL,
  origin_lat       double precision,
  origin_lng       double precision,
  dest_label       text NOT NULL,
  dest_lat         double precision,
  dest_lng         double precision,
  distance_km      numeric(8,1),
  duration_min     int NOT NULL,
  rate_per_km      numeric(12,2),
  total_ars        numeric(14,2) NOT NULL,
  margin_min       int NOT NULL,
  quote_id         uuid REFERENCES quotes(id),
  paid_payment_id  text,                          -- pago que confirmó el viaje
  notes            text,
  review_reason    text,                          -- p. ej. pago aprobado con horario ya ocupado
  resolved_at      timestamptz,
  last_reconciled_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  confirmed_at     timestamptz,
  CHECK (end_at > start_at),
  -- La base de datos impide dos viajes superpuestos (retenidos o confirmados),
  -- aunque dos personas intenten pagar al mismo tiempo.
  CONSTRAINT bookings_no_overlap EXCLUDE USING gist (occupied WITH &&)
    WHERE (status IN ('hold', 'confirmed'))
);
CREATE INDEX bookings_start_idx ON bookings (start_at);
CREATE INDEX bookings_status_idx ON bookings (status);

-- Cada intento de pago abierto con un proveedor (preferencia de Mercado Pago, checkout demo…).
CREATE TABLE checkouts (
  id            text PRIMARY KEY,
  booking_id    uuid NOT NULL REFERENCES bookings(id),
  provider      text NOT NULL,
  redirect_url  text NOT NULL,
  amount        numeric(14,2) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Pagos informados por el proveedor. Único por proveedor + id: una notificación repetida no duplica nada.
CREATE TABLE payments (
  id                   serial PRIMARY KEY,
  booking_id           uuid REFERENCES bookings(id),
  provider             text NOT NULL,
  provider_payment_id  text NOT NULL,
  status               text NOT NULL,
  status_detail        text,
  amount               numeric(14,2),
  currency             text,
  review_reason        text,          -- importe distinto, pago duplicado, horario ocupado…
  resolved_at          timestamptz,
  raw                  jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_payment_id)
);

CREATE TABLE webhook_events (
  id           serial PRIMARY KEY,
  provider     text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  query        jsonb,
  body         jsonb,
  valid        boolean NOT NULL,
  result       text
);

-- Avisos. Único por reserva + destinatario + tipo: nunca se envía dos veces el mismo aviso.
CREATE TABLE notifications (
  id                   serial PRIMARY KEY,
  booking_id           uuid NOT NULL REFERENCES bookings(id),
  recipient            text NOT NULL CHECK (recipient IN ('passenger', 'driver')),
  kind                 text NOT NULL CHECK (kind IN ('confirmed', 'conflict')),
  channel              text NOT NULL,
  to_phone             text,
  body                 text NOT NULL,
  params               jsonb NOT NULL DEFAULT '[]',
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts             int NOT NULL DEFAULT 0,
  last_error           text,
  provider_message_id  text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  UNIQUE (booking_id, recipient, kind)
);

-- Solo para el modo demostración: pagos simulados.
CREATE TABLE demo_payments (
  id             text PRIMARY KEY,
  checkout_id    text NOT NULL REFERENCES checkouts(id),
  booking_id     uuid NOT NULL REFERENCES bookings(id),
  status         text NOT NULL,
  status_detail  text,
  amount         numeric(14,2) NOT NULL,
  currency       text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

INSERT INTO settings (id) VALUES (1);
-- Horario habitual inicial: lunes a sábado de 8 a 20 h. El chofer lo cambia desde su panel.
INSERT INTO weekly_hours (weekday, start_time, end_time)
SELECT d, '08:00', '20:00' FROM generate_series(1, 6) AS d;
