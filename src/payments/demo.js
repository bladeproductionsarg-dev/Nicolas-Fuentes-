// Pasarela de DEMOSTRACIÓN: imita el circuito de Mercado Pago (checkout → notificación → consulta del pago)
// sin mover dinero. Solo se activa cuando no hay MP_ACCESS_TOKEN y nunca con APP_ENV=production.
import crypto from 'node:crypto';

export function createDemoPayments(cfg, db) {
  const toPayment = (r) => ({
    id: r.id,
    status: r.status,
    statusDetail: r.status_detail,
    amount: Number(r.amount),
    currency: r.currency,
    externalReference: r.booking_id,
    raw: { demo: true, ...r },
  });

  return {
    name: 'demo',
    method: 'mercadopago',
    label: 'Mercado Pago (demostración)',

    async createCheckout(booking) {
      const id = `demo_chk_${crypto.randomBytes(6).toString('hex')}`;
      return { id, redirectUrl: `/demo/pago/${id}` };
    },

    verifyWebhook({ body }) {
      // El checkout demo llama directamente al procesador interno; este endpoint no recibe avisos externos.
      if (body?.demo && body?.paymentId) return { ok: true, paymentId: String(body.paymentId) };
      return { ok: false, reason: 'ignored', ignored: true };
    },

    async getPayment(id) {
      const { rows } = await db.query('SELECT * FROM demo_payments WHERE id = $1', [id]);
      if (!rows.length) {
        const err = new Error('Pago demo inexistente');
        err.status = 404;
        throw err;
      }
      return toPayment(rows[0]);
    },

    async searchByReference(ref) {
      const { rows } = await db.query('SELECT * FROM demo_payments WHERE booking_id = $1 ORDER BY created_at DESC', [ref]);
      return rows.map(toPayment);
    },

    /** Simula lo que haría el pasajero en el checkout. */
    async simulate(checkoutId, outcome, { amountOverride } = {}) {
      const { rows } = await db.query('SELECT * FROM checkouts WHERE id = $1', [checkoutId]);
      if (!rows.length) return null;
      const chk = rows[0];
      const map = {
        approve: ['approved', 'accredited'],
        pending: ['in_process', 'pending_review_manual'],
        reject: ['rejected', 'cc_rejected_insufficient_amount'],
      };
      const [status, detail] = map[outcome];
      const id = `demo_pay_${crypto.randomBytes(6).toString('hex')}`;
      await db.query(
        `INSERT INTO demo_payments (id, checkout_id, booking_id, status, status_detail, amount, currency) VALUES ($1,$2,$3,$4,$5,$6,'ARS')`,
        [id, checkoutId, chk.booking_id, status, detail, amountOverride ?? chk.amount],
      );
      return id;
    },

    /** Simula que un pago pendiente se acredita o se rechaza más tarde. */
    async settle(paymentId, outcome) {
      const [status, detail] = outcome === 'approve' ? ['approved', 'accredited'] : ['rejected', 'cc_rejected_other_reason'];
      await db.query('UPDATE demo_payments SET status = $2, status_detail = $3 WHERE id = $1', [paymentId, status, detail]);
    },
  };
}
