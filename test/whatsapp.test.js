// Avisos por WhatsApp: "entregado" solo con la confirmación del proveedor; si falla uno, se reintenta solo ese.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, checkoutIdOf } from './helpers.js';
import { createMessenger } from '../src/messaging/index.js';

let env;
let cookie;
const sent = [];
let failDriver = true;
const fakeFetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  sent.push(body);
  if (failDriver && body.to === '5491111111111') return { ok: false, status: 400, json: async () => ({ error: { message: 'Número no registrado en WhatsApp' } }) };
  return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.${sent.length}` }] }) };
};

before(async () => {
  const messenger = createMessenger({ messaging: { provider: 'whatsapp', whatsappToken: 't', whatsappPhoneNumberId: '1', whatsappApiVersion: 'v21.0', templateLang: 'es_AR' } }, { fetchImpl: fakeFetch });
  env = await startEnv({ messenger });
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  await env.call('PUT', '/api/chofer/ajustes', { driverPhone: '11 1111 1111' }, { cookie });
});
after(async () => { await env?.stop(); });

const statusWebhook = (id, status) => env.call('POST', '/api/webhooks/whatsapp', { entry: [{ changes: [{ value: { statuses: [{ id, status, ...(status === 'failed' ? { errors: [{ code: 131026, title: 'Mensaje no entregable' }] } : {}) }] } }] }] });

test('aceptado → entregado solo con la confirmación de WhatsApp; el aviso fallido se reintenta solo', async () => {
  const r = await env.call('POST', '/api/routes', { originId: 'prueba-cerca', destinationId: 'prueba-club', date: '2026-12-14' });
  const b = await env.call('POST', '/api/bookings', { quoteId: r.data.options[0].quote.id, date: '2026-12-14', time: '10:00', name: 'Ana', phone: '11 2222 2222', passengers: 2 });
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b)}`, { outcome: 'approve' });
  const rows = async () => (await env.db.query('SELECT id, recipient, status, provider_message_id, last_error FROM notifications ORDER BY recipient')).rows;
  let [driver, passenger] = await rows();
  assert.equal(passenger.status, 'accepted', 'aceptado por WhatsApp, todavía sin confirmación de entrega');
  assert.equal(driver.status, 'failed');
  assert.match(driver.last_error, /no registrado/);
  // La reserva sigue confirmada aunque falle el aviso del chofer.
  const st = await env.call('GET', `/api/bookings/${b.data.code}?t=${b.data.token}`);
  assert.equal(st.data.status, 'confirmed');

  await statusWebhook(passenger.provider_message_id, 'sent');
  assert.equal((await rows())[1].status, 'accepted');
  await statusWebhook(passenger.provider_message_id, 'delivered');
  assert.equal((await rows())[1].status, 'delivered');

  // Reintento solo del aviso del chofer: el del pasajero no se reenvía.
  failDriver = false;
  const before = sent.length;
  const retry = await env.call('POST', `/api/chofer/mensajes/${driver.id}/reintentar`, {}, { cookie });
  assert.equal(retry.data.status, 'accepted');
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).to, '5491111111111');
  [driver] = await rows();
  await statusWebhook(driver.provider_message_id, 'read');
  assert.equal((await rows())[0].status, 'delivered');
  // Un estado repetido no cambia nada; un "entregado" no se puede reintentar.
  await statusWebhook(driver.provider_message_id, 'delivered');
  const again = await env.call('POST', `/api/chofer/mensajes/${driver.id}/reintentar`, {}, { cookie });
  assert.equal(again.data.status, 'not_retryable');
});

test('verificación del webhook de WhatsApp', async () => {
  const r = await env.call('GET', '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=123');
  assert.equal(r.status, 403);
});
