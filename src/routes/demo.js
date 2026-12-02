// Rutas del checkout de DEMOSTRACIÓN. Solo se montan cuando no hay credenciales de Mercado Pago
// y nunca con APP_ENV=production.
import express from 'express';
import { AppError, processPaymentId } from '../bookings.js';
import { formatArs } from '../time.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function demoRoutes(deps) {
  const { db, payments } = deps;
  const r = express.Router();

  r.get('/api/demo/checkout/:id', wrap(async (req, res) => {
    const { rows } = await db.query(
      `SELECT c.id, c.amount, b.code, b.access_token, b.status, b.hold_expires_at
         FROM checkouts c JOIN bookings b ON b.id = c.booking_id WHERE c.id = $1`,
      [req.params.id],
    );
    if (!rows.length) throw new AppError(404, 'not_found', 'Pago inexistente');
    const c = rows[0];
    res.json({ id: c.id, amountLabel: formatArs(c.amount), code: c.code, returnUrl: `/reserva/${c.code}?t=${c.access_token}` });
  }));

  // outcome: approve | pending | reject. notifyTimes: cuántas veces "llega" la notificación (para probar duplicados).
  r.post('/api/demo/checkout/:id', wrap(async (req, res) => {
    const outcome = req.body?.outcome;
    if (!['approve', 'pending', 'reject'].includes(outcome)) throw new AppError(400, 'outcome', 'Opción inválida');
    const paymentId = await payments.demo.simulate(req.params.id, outcome);
    if (!paymentId) throw new AppError(404, 'not_found', 'Pago inexistente');
    const times = Math.min(Math.max(Number(req.body?.notifyTimes) || 1, 1), 3);
    const results = [];
    for (let i = 0; i < times; i++) results.push((await processPaymentId(deps, paymentId, 'demo')).outcome);
    res.json({ paymentId, results });
  }));

  // Simula que un pago pendiente se acredita (o se rechaza) más tarde.
  r.post('/api/demo/bookings/:code/settle', wrap(async (req, res) => {
    const outcome = req.body?.outcome === 'reject' ? 'reject' : 'approve';
    const { rows } = await db.query(
      `SELECT d.id FROM demo_payments d JOIN bookings b ON b.id = d.booking_id
        WHERE b.code = $1 AND b.access_token = $2 AND d.status = 'in_process' ORDER BY d.created_at DESC LIMIT 1`,
      [req.params.code, req.body?.t],
    );
    if (!rows.length) throw new AppError(404, 'not_found', 'No hay un pago pendiente para acreditar');
    await payments.demo.settle(rows[0].id, outcome);
    const result = await processPaymentId(deps, rows[0].id, 'demo');
    res.json({ outcome: result.outcome });
  }));

  return r;
}
