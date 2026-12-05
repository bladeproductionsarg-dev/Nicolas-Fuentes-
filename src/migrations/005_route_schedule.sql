-- Turnos calculados por recorrido: base de salida del chofer y valores iniciales pedidos por el cliente
-- (salidas cada 30 minutos y 5 minutos de margen operativo por viaje, configurables en "Mi agenda").
ALTER TABLE settings
  ADD COLUMN base_label text,
  ADD COLUMN base_lat   double precision,
  ADD COLUMN base_lng   double precision;

UPDATE settings
   SET margin_min = 5,
       slot_step_min = 30,
       base_label = 'Prueba · Base de Nicolas, Ituzaingó',
       base_lat = -34.648,
       base_lng = -58.679
 WHERE id = 1;
