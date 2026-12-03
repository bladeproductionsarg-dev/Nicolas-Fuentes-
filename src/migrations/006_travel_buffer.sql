-- Colchón por contratiempos (tránsito, demoras) sobre cada tiempo de manejo que da el mapa:
-- se suma un porcentaje, con un mínimo de minutos. Se configura en "Mi agenda".
ALTER TABLE settings
  ADD COLUMN buffer_pct int NOT NULL DEFAULT 40 CHECK (buffer_pct BETWEEN 0 AND 200),
  ADD COLUMN buffer_min int NOT NULL DEFAULT 5 CHECK (buffer_min BETWEEN 0 AND 60);

-- Minutos que da el mapa, sin colchón (se muestran al pasajero junto con el tiempo previsto).
ALTER TABLE quotes ADD COLUMN drive_min int;
