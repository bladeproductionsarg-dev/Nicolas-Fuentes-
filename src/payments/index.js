// Medios de pago. Hoy solo Mercado Pago; para sumar otro (transferencia, efectivo, etc.)
// se agrega un proveedor con la misma interfaz y se lo habilita en PAYMENT_METHODS.
import { createMercadoPago } from './mercadopago.js';
import { createDemoPayments } from './demo.js';

export const PAYMENT_METHOD_LABELS = {
  mercadopago: 'Mercado Pago (tarjeta de débito, crédito o dinero en cuenta)',
};

export function createPayments(cfg, db) {
  return cfg.mercadopago.provider === 'mercadopago' ? createMercadoPago(cfg) : createDemoPayments(cfg, db);
}
