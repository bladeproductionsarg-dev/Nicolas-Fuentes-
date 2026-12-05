-- Cantidad de pasajeros (obligatoria al reservar) y playlist de música opcional para el viaje.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS max_passengers integer NOT NULL DEFAULT 4
  CHECK (max_passengers BETWEEN 1 AND 20);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS passengers integer
  CHECK (passengers IS NULL OR passengers BETWEEN 1 AND 20);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS playlist_url text
  CHECK (playlist_url IS NULL OR length(playlist_url) <= 500);
