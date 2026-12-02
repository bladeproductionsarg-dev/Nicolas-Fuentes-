// Integración con Mercado Pago usando una API simulada: firma del webhook, verificación del
// estado/importe/moneda/reserva consultando la API, notificaciones duplicadas y notificaciones perdidas.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startEnv } from './helpers.js';
import { createMercadoPago } from '../src/payments/mercadopago.js';

const SECRET = 'clave-webhook-de-prueba';
const mpPayments = new Map(); // id → pago en la "API"
const preferences = [];
let env;

function fakeFetch(url, opts = {}) {
  const u = new URL(url);
  const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  if (u.pathname === '/checkout/preferences' && opts.method === 'POST') {
    const body = JSON.parse(opts.body);
    const id = `pref-${preferences.length + 1}`;
    preferences.push({ id, body });
    return json(201, { id, init_point: `https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=${id}`, sandbox_init_point: 'x' });
  }
  const m = /^\/v1\/payments\/(\w+)$/.exec(u.pathname);
  if (m && m[1] !== 'search') {
    const p = mpPayments.get(m[1]);
    return p ? json(200, p) : json(404, { message: 'not found' });
  }
  if (u.pathname === '/v1/payments/search') {
    const ref = u.searchParams.get('external_reference');
    return json(200, { results: [...mpPayments.values()].filter((p) => p.external_reference === ref) });
  }
  return json(404, {});
}

function signed(paymentId) {
  const ts = String(Date.now());
  const requestId = crypto.randomUUID();
  const v1 = crypto.createHmac('sha256', SECRET).update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest('hex');
  return { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId };
}

const webhook = (paymentId, headers) => env.call('POST', `/api/webhooks/mercadopago?data.id=${paymentId}&type=payment`, { action: 'payment.updated', type: 'payment', data: { id: paymentId } }, headers);

before(async () => {
  env = await startEnv({
    cfgOverrides: { mercadopago: { provider: 'mercadopago', accessToken: 'TEST-123', webhookSecret: SECRET, binaryMode: false } },
    payments: (cfg, opts) => createMercadoPago(cfg, { ...opts, fetchImpl: fakeFetch }),
  });
});
after(async () => { await env.stop(); });

async function bookingId(code) {
  return (await env.db.query('SELECT id FROM bookings WHERE code = $1', [code])).rows[0].id;
}

test('crea la preferencia por el importe exacto, con la reserva asociada y vencimiento igual a la retención', async () => {
  const { quote, booking } = await env.hold({ date: '2026-12-03', time: '09:00' });
  assert.equal(booking.status, 201);
  assert.match(booking.data.checkoutUrl, /^https:\/\/www\.mercadopago\.com\.ar\//);
  const pref = preferences.at(-1).body;
  assert.equal(pref.items[0].unit_price, quote.quote.total);
  assert.equal(pref.items[0].currency_id, 'ARS');
  assert.equal(pref.external_reference, await bookingId(booking.data.code));
  assert.equal(new Date(pref.expiration_date_to).toISOString(), new Date(booking.data.holdExpiresAt).toISOString());
  assert.match(pref.notification_url, /\/api\/webhooks\/mercadopago/);
  assert.deepEqual(pref.payment_methods.excluded_payment_types.map((x) => x.id), ['ticket', 'atm']);
});

test('webhook firmado y recibido dos veces: una sola confirmación y un solo aviso por destinatario', async () => {
  const { quote, booking } = await env.hold({ date: '2026-12-03', time: '11:00' });
  const id = await bookingId(booking.data.code);
  mpPayments.set('1001', { id: 1001, status: 'approved', status_detail: 'accredited', transaction_amount: quote.quote.total, currency_id: 'ARS', external_reference: id });

  // Al volver del checkout, la app no confía en los parámetros de la URL: consulta la API,
  // encuentra el pago aprobado real y recién ahí confirma.
  const v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}&payment_id=1001&status=approved`);
  assert.equal(v.data.status, 'confirmed');

  const r1 = await webhook('1001', signed('1001'));
  const r2 = await webhook('1001', signed('1001'));
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const { rows } = await env.db.query('SELECT recipient, attempts FROM notifications WHERE booking_id = $1 ORDER BY recipient', [id]);
  assert.deepEqual(rows.map((r) => [r.recipient, r.attempts]), [['driver', 1], ['passenger', 1]]);
  const { rows: ev } = await env.db.query(`SELECT result FROM webhook_events WHERE valid ORDER BY id DESC LIMIT 2`);
  assert.deepEqual(ev.map((e) => e.result), ['already_confirmed', 'already_confirmed']);
});

test('volver del checkout sin pago real no confirma el viaje', async () => {
  const { booking } = await env.hold({ date: '2026-12-03', time: '15:00' });
  const v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}&payment_id=999&status=approved&collection_status=approved`);
  assert.equal(v.data.status, 'hold');
});

test('firma inválida: se rechaza; un aviso sin firma solo se usa para consultar la API', async () => {
  const { quote, booking } = await env.hold({ date: '2026-12-04', time: '09:00' });
  const id = await bookingId(booking.data.code);
  mpPayments.set('2001', { id: 2001, status: 'approved', transaction_amount: quote.quote.total, currency_id: 'ARS', external_reference: id });
  const bad = await webhook('2001', { 'x-signature': 'ts=1,v1=deadbeef', 'x-request-id': 'x' });
  assert.equal(bad.status, 401);
  const { rows } = await env.db.query('SELECT status FROM bookings WHERE id = $1', [id]);
  assert.equal(rows[0].status, 'hold');
  // Sin firma: no se confía en el aviso, pero se consulta el pago real en la API (que sí está aprobado).
  const none = await webhook('2001', {});
  assert.equal(none.status, 200);
  const { rows: after } = await env.db.query('SELECT status FROM bookings WHERE id = $1', [id]);
  assert.equal(after[0].status, 'confirmed');
});

test('importe o moneda distintos: no se confirma y queda para revisar', async () => {
  const { quote, booking } = await env.hold({ date: '2026-12-04', time: '12:00' });
  const id = await bookingId(booking.data.code);
  mpPayments.set('3001', { id: 3001, status: 'approved', transaction_amount: quote.quote.total - 100, currency_id: 'ARS', external_reference: id });
  await webhook('3001', signed('3001'));
  mpPayments.set('3002', { id: 3002, status: 'approved', transaction_amount: quote.quote.total, currency_id: 'USD', external_reference: id });
  await webhook('3002', signed('3002'));
  const { rows } = await env.db.query('SELECT status FROM bookings WHERE id = $1', [id]);
  assert.equal(rows[0].status, 'hold');
  const { rows: pays } = await env.db.query('SELECT review_reason FROM payments WHERE booking_id = $1 ORDER BY id', [id]);
  assert.equal(pays.length, 2);
  assert.ok(pays.every((p) => /no coinciden/.test(p.review_reason)));
});

test('pago de una reserva inexistente o de otra reserva: no confirma nada', async () => {
  mpPayments.set('4001', { id: 4001, status: 'approved', transaction_amount: 100, currency_id: 'ARS', external_reference: 'otra-cosa' });
  const r = await webhook('4001', signed('4001'));
  assert.equal(r.status, 200);
  const { rows } = await env.db.query(`SELECT review_reason FROM payments WHERE provider_payment_id = '4001'`);
  assert.match(rows[0].review_reason, /sin reserva/);
});

test('si se pierde la notificación, la consulta de estado encuentra el pago y confirma (el pasajero cerró la página)', async () => {
  const { quote, booking } = await env.hold({ date: '2026-12-05', time: '09:00' });
  const id = await bookingId(booking.data.code);
  mpPayments.set('5001', { id: 5001, status: 'in_process', status_detail: 'pending_review_manual', transaction_amount: quote.quote.total, currency_id: 'ARS', external_reference: id });
  let v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(v.data.paymentStatus, 'pending');
  mpPayments.get('5001').status = 'approved';
  // El webhook de acreditación llega aunque nadie tenga la página abierta.
  await webhook('5001', signed('5001'));
  v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(v.data.status, 'confirmed');
});

test('un segundo pago aprobado para un viaje ya pagado queda marcado como duplicado', async () => {
  const { quote, booking } = await env.hold({ date: '2026-12-05', time: '12:00' });
  const id = await bookingId(booking.data.code);
  mpPayments.set('6001', { id: 6001, status: 'approved', transaction_amount: quote.quote.total, currency_id: 'ARS', external_reference: id });
  mpPayments.set('6002', { id: 6002, status: 'approved', transaction_amount: quote.quote.total, currency_id: 'ARS', external_reference: id });
  await webhook('6001', signed('6001'));
  await webhook('6002', signed('6002'));
  const { rows } = await env.db.query(`SELECT provider_payment_id, review_reason FROM payments WHERE booking_id = $1 ORDER BY id`, [id]);
  assert.equal(rows[0].review_reason, null);
  assert.match(rows[1].review_reason, /duplicado/);
  const { rows: n } = await env.db.query('SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1', [id]);
  assert.equal(n[0].n, 2);
});
