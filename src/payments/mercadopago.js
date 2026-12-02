// Mercado Pago Checkout Pro.
// - createCheckout: crea una preferencia por el importe exacto de la reserva (external_reference = id de la reserva).
// - verifyWebhook: valida la firma x-signature con la clave secreta de webhooks.
// - getPayment / searchByReference: consultan el estado real del pago en la API (nunca se confía en el retorno del navegador).
import crypto from 'node:crypto';

const API = 'https://api.mercadopago.com';

export function createMercadoPago(cfg, { fetchImpl = fetch, getToken } = {}) {
  const mp = cfg.mercadopago;

  async function call(path, { method = 'GET', body, idempotencyKey } = {}) {
    // Token de la cuenta del cliente conectada por OAuth o, si no hay, el de la configuración.
    const token = getToken ? await getToken() : mp.accessToken;
    if (!token) {
      const err = new Error('Mercado Pago no está conectado');
      err.status = 503;
      throw err;
    }
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`Mercado Pago ${res.status}: ${data?.message || 'error'}`);
      err.status = res.status === 404 ? 404 : 502;
      throw err;
    }
    return data;
  }

  function toPayment(p) {
    return {
      id: String(p.id),
      status: p.status, // approved | pending | in_process | authorized | rejected | cancelled | refunded | charged_back
      statusDetail: p.status_detail,
      amount: Number(p.transaction_amount),
      currency: p.currency_id,
      externalReference: p.external_reference,
      raw: { id: p.id, status: p.status, status_detail: p.status_detail, transaction_amount: p.transaction_amount, currency_id: p.currency_id, external_reference: p.external_reference, date_approved: p.date_approved, payment_method_id: p.payment_method_id },
    };
  }

  return {
    name: 'mercadopago',
    method: 'mercadopago',
    label: 'Mercado Pago',

    async createCheckout(booking, { returnUrl, title }) {
      const body = {
        items: [{ id: booking.code, title, quantity: 1, currency_id: 'ARS', unit_price: Number(booking.total_ars) }],
        payer: { name: booking.passenger_name },
        external_reference: booking.id,
        notification_url: `${cfg.publicUrl}/api/webhooks/mercadopago?source_news=webhooks`,
        back_urls: { success: returnUrl, pending: returnUrl, failure: returnUrl },
        auto_return: 'approved',
        binary_mode: mp.binaryMode,
        expires: true,
        expiration_date_from: new Date(Date.now() - 60000).toISOString(),
        expiration_date_to: new Date(booking.hold_expires_at).toISOString(),
        // Se excluyen pagos en efectivo / cajero: tardan días en acreditarse y la franja se retiene solo unos minutos.
        payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }], installments: 1 },
        ...(mp.statementDescriptor ? { statement_descriptor: mp.statementDescriptor.slice(0, 22) } : {}),
      };
      const pref = await call('/checkout/preferences', { method: 'POST', body, idempotencyKey: `${booking.id}-${booking.hold_expires_at.getTime?.() ?? booking.hold_expires_at}` });
      return { id: pref.id, redirectUrl: mp.useSandbox ? pref.sandbox_init_point : pref.init_point };
    },

    /** Valida la firma. Devuelve { ok, paymentId } o { ok: false, reason }. */
    verifyWebhook({ headers, query, body }) {
      const type = query.type || query.topic || body?.type || body?.topic;
      const dataId = query['data.id'] || body?.data?.id || (type === 'payment' ? query.id : undefined);
      if (type !== 'payment' || !dataId) return { ok: false, reason: 'ignored', ignored: true };
      const sig = String(headers['x-signature'] || '');
      // Sin firma o sin clave configurada se acepta el aviso, pero nunca se confía en su contenido:
      // estado, importe, moneda y reserva se consultan siempre en la API con el token propio.
      // Si llega una firma y hay clave, tiene que ser válida.
      if (!sig || !mp.webhookSecret) return { ok: true, paymentId: String(dataId), unsigned: true };
      const requestId = String(headers['x-request-id'] || '');
      const parts = Object.fromEntries(sig.split(',').map((kv) => kv.trim().split('=').map((s) => s.trim())));
      if (!parts.ts || !parts.v1) return { ok: false, reason: 'bad_signature' };
      const id = /^[a-z0-9]+$/i.test(String(dataId)) ? String(dataId).toLowerCase() : String(dataId);
      let manifest = `id:${id};`;
      if (requestId) manifest += `request-id:${requestId};`;
      manifest += `ts:${parts.ts};`;
      const expected = crypto.createHmac('sha256', mp.webhookSecret).update(manifest).digest('hex');
      const a = Buffer.from(expected);
      const b = Buffer.from(parts.v1);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'bad_signature' };
      return { ok: true, paymentId: String(dataId) };
    },

    async getPayment(id) {
      return toPayment(await call(`/v1/payments/${encodeURIComponent(id)}`));
    },

    async searchByReference(ref) {
      const data = await call(`/v1/payments/search?external_reference=${encodeURIComponent(ref)}&sort=date_created&criteria=desc&limit=10`);
      return (data.results || []).map(toPayment);
    },
  };
}
