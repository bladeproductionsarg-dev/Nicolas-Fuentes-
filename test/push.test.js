// Notificaciones web al chofer: se envían al confirmar, una sola vez, y se limpian las bajas.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, checkoutIdOf } from './helpers.js';

const sent = [];
let failWith = null;
let env;
let cookie;

before(async () => {
  env = await startEnv({
    pushSend: async (sub, payload) => {
      if (failWith) { const e = new Error('Gone'); e.statusCode = failWith; throw e; }
      sent.push({ endpoint: sub.endpoint, payload });
    },
  });
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { await env.stop(); });

const sub = (n) => ({ endpoint: `https://push.example.com/${n}`, keys: { p256dh: 'BPk', auth: 'aut' } });

test('el panel genera la clave pública y registra el celular del chofer', async () => {
  assert.equal((await env.call('GET', '/api/chofer/push')).status, 401);
  const k = await env.call('GET', '/api/chofer/push', undefined, { cookie });
  assert.ok(k.data.publicKey.length > 40);
  assert.equal(k.data.devices, 0);
  const again = await env.call('GET', '/api/chofer/push', undefined, { cookie });
  assert.equal(again.data.publicKey, k.data.publicKey); // la clave queda guardada
  const bad = await env.call('POST', '/api/chofer/push/suscribir', { subscription: { endpoint: 'http://x' } }, { cookie });
  assert.equal(bad.status, 400);
  const ok = await env.call('POST', '/api/chofer/push/suscribir', { subscription: sub(1), device: 'Android' }, { cookie });
  assert.equal(ok.data.devices, 1);
  const prueba = await env.call('POST', '/api/chofer/push/prueba', {}, { cookie });
  assert.equal(prueba.data.delivered, 1);
});

test('al confirmarse un pago el chofer recibe una sola notificación web, aunque el aviso de pago llegue dos veces', async () => {
  sent.length = 0;
  const { booking } = await env.hold({ date: '2026-12-03', time: '09:00', name: 'Rosa Pérez' });
  const pay = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(booking)}`, { outcome: 'approve', notifyTimes: 2 });
  assert.deepEqual(pay.data.results, ['confirmed', 'already_confirmed']);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.title, /Tenés un viaje confirmado · 09:00 h/);
  assert.match(sent[0].payload.body, /Rosa Pérez/);
  const { rows } = await env.db.query(
    `SELECT n.recipient, n.status, n.channel FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 ORDER BY recipient`,
    [booking.data.code],
  );
  assert.deepEqual(rows.map((r) => [r.recipient, r.status, r.channel]), [['driver', 'accepted', 'web'], ['passenger', 'simulated', 'demo']]);
});

test('si el celular dio de baja los avisos, se borra y el aviso queda para reintentar', async () => {
  sent.length = 0;
  failWith = 410;
  const { booking } = await env.hold({ date: '2026-12-03', time: '14:00', name: 'Beto' });
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(booking)}`, { outcome: 'approve' });
  failWith = null;
  const k = await env.call('GET', '/api/chofer/push', undefined, { cookie });
  assert.equal(k.data.devices, 0);
  const { rows: [n] } = await env.db.query(
    `SELECT n.id, n.status, n.last_error FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 AND recipient = 'driver'`,
    [booking.data.code],
  );
  assert.equal(n.status, 'failed');
  assert.match(n.last_error, /activar los avisos|Activar avisos/i);
  // El chofer vuelve a activar los avisos y reintenta: llega una vez.
  await env.call('POST', '/api/chofer/push/suscribir', { subscription: sub(2) }, { cookie });
  const r = await env.call('POST', `/api/chofer/mensajes/${n.id}/reintentar`, {}, { cookie });
  assert.equal(r.data.status, 'accepted');
  assert.equal(sent.length, 1);
  const r2 = await env.call('POST', `/api/chofer/mensajes/${n.id}/reintentar`, {}, { cookie });
  assert.equal(r2.data.status, 'not_retryable');
  assert.equal(sent.length, 1);
});
