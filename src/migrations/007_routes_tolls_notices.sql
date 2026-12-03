-- Elección de camino y peajes.
-- Las cabinas (barrier=toll_booth de OpenStreetMap) se detectan sobre el recorrido; se agrupan en plazas
-- y Nicolás carga el importe de cada plaza, por sentido y franja horaria si hace falta.
CREATE TABLE toll_plazas (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  operator    text,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  source      text NOT NULL DEFAULT 'osm' CHECK (source IN ('osm', 'prueba')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE toll_booths (
  key         text PRIMARY KEY,            -- id del nodo de OpenStreetMap, o "prueba-…"
  plaza_id    int NOT NULL REFERENCES toll_plazas(id) ON DELETE CASCADE,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL
);

CREATE TABLE toll_rates (
  id          serial PRIMARY KEY,
  plaza_id    int NOT NULL REFERENCES toll_plazas(id) ON DELETE CASCADE,
  direction   text NOT NULL DEFAULT 'ambos' CHECK (direction IN ('ambos', 'hacia_capital', 'hacia_provincia')),
  start_time  time,                        -- franja horaria opcional (ej.: hora pico)
  end_time    time,
  amount      numeric(12,2) NOT NULL CHECK (amount >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((start_time IS NULL) = (end_time IS NULL))
);

-- Peaje de prueba para los ejemplos (Ramos Mejía ↔ Ituzaingó con tiempos fijos).
WITH p AS (
  INSERT INTO toll_plazas (name, operator, lat, lng, source)
  VALUES ('Prueba · Peaje Acceso Oeste', 'Ejemplo', -34.6307, -58.6525, 'prueba') RETURNING id
)
INSERT INTO toll_booths (key, plaza_id, lat, lng) SELECT 'prueba-peaje-ao', id, -34.6307, -58.6525 FROM p;
INSERT INTO toll_rates (plaza_id, direction, amount)
SELECT id, 'ambos', 1200 FROM toll_plazas WHERE source = 'prueba';

-- Cada opción de camino es una cotización: viaje (km × tarifa) + peajes = total.
ALTER TABLE quotes
  ADD COLUMN route_label  text,
  ADD COLUMN route_group  uuid,
  ADD COLUMN trip_ars     numeric(14,2),
  ADD COLUMN tolls        jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN toll_pending boolean NOT NULL DEFAULT false;

-- La reserva guarda el camino elegido y el desglose pagado.
ALTER TABLE bookings
  ADD COLUMN route_label text,
  ADD COLUMN trip_ars    numeric(14,2),
  ADD COLUMN toll_ars    numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN tolls       jsonb NOT NULL DEFAULT '[]';

-- Estado real de cada aviso: simulado (demo), aceptado por el proveedor, entregado (confirmado por el proveedor) o fallido.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_status_check;
UPDATE notifications SET status = 'simulated' WHERE status = 'sent' AND channel = 'demo';
UPDATE notifications SET status = 'accepted' WHERE status = 'sent';
ALTER TABLE notifications
  ADD CONSTRAINT notifications_status_check CHECK (status IN ('pending', 'sending', 'simulated', 'accepted', 'delivered', 'failed')),
  ADD COLUMN delivered_at timestamptz,
  ADD COLUMN provider_status text;
CREATE INDEX notifications_provider_msg ON notifications (provider_message_id);
