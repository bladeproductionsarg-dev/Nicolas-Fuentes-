-- Preferencias de navegación de Nicolás (Waze) y tramos que él marca en mal estado.
ALTER TABLE settings
  ADD COLUMN pickup_avoid_tolls boolean NOT NULL DEFAULT false, -- al ir a buscar al pasajero
  ADD COLUMN avoid_unpaved      boolean NOT NULL DEFAULT true;  -- caminos sin pavimentar (avoid_trails de Waze)

-- Una cuadra o tramo: desde un punto hasta otro de la misma calle.
CREATE TABLE road_reports (
  id           serial PRIMARY KEY,
  label        text NOT NULL,              -- ej.: "Belgrano 300 a 400, Ramos Mejía"
  kind         text NOT NULL CHECK (kind IN ('pozos', 'lomas', 'calzada', 'otro')),
  note         text,
  from_label   text NOT NULL,
  from_lat     double precision NOT NULL,
  from_lng     double precision NOT NULL,
  to_label     text NOT NULL,
  to_lat       double precision NOT NULL,
  to_lng       double precision NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz                -- se quitó la marca (lo repararon)
);

-- Tramos marcados que atraviesa cada camino cotizado / reservado (como observación para el chofer).
ALTER TABLE quotes ADD COLUMN road_hits jsonb NOT NULL DEFAULT '[]';
ALTER TABLE bookings ADD COLUMN road_hits jsonb NOT NULL DEFAULT '[]';
