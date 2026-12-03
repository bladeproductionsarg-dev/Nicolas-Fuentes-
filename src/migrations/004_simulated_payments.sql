-- Pago simulado para demostraciones: mientras está activo (y la app no está en producción),
-- el pasajero ve una pantalla de pago de prueba en lugar de Mercado Pago.
-- Se apaga desde el panel del chofer o solo, al conectar una cuenta de Mercado Pago.
ALTER TABLE settings ADD COLUMN simulated_payments boolean NOT NULL DEFAULT true;
