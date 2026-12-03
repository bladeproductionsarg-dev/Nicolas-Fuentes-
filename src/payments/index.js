// Medios de pago. Hoy solo Mercado Pago; para sumar otro (transferencia, efectivo, etc.)
// se agrega un proveedor con la misma interfaz y se lo habilita en PAYMENT_METHODS.
import { createMercadoPago } from './mercadopago.js';
import { createDemoPayments } from './demo.js';
import { AppError } from '../errors.js';

export const PAYMENT_METHOD_LABELS = {
  mercadopago: 'Mercado Pago (tarjeta de débito, crédito o dinero en cuenta)',
};

/**
 * Elige con qué se cobra en cada momento:
 * - Mercado Pago real, si hay una cuenta conectada (OAuth) o MP_ACCESS_TOKEN;
 * - el simulador, si no hay ninguna y la app no está en producción.
 */
export function createPayments(cfg, db, account, { mpFactory = createMercadoPago } = {}) {
  const mp = mpFactory(cfg, { getToken: () => account.token() });
  const demo = createDemoPayments(cfg, db);
  const simulated = async () => {
    if (cfg.appEnv === 'production') return false;
    const { rows } = await db.query('SELECT simulated_payments FROM settings WHERE id = 1');
    return Boolean(rows[0]?.simulated_payments);
  };
  return {
    mp,
    demo,
    simulated,
    async live() {
      if (await simulated()) return false;
      return Boolean(await account.token());
    },
    async active() {
      if (await simulated()) return demo;
      if (await account.token()) return mp;
      if (cfg.appEnv !== 'production') return demo;
      throw new AppError(503, 'payment_unavailable', 'Todavía no se pueden recibir pagos. Probá de nuevo más tarde.');
    },
    get(name) {
      return name === 'demo' ? demo : mp;
    },
  };
}
