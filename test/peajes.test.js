// Elección de camino con peajes (lugares de prueba Ramos Mejía ↔ Ituzaingó, tiempos fijos) y avisos de confirmación.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, checkoutIdOf } from './helpers.js';

let env;
let cookie;
before(async () => {
  env = await startEnv();
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { await env?.stop(); });

const routes = (date, from = 'ramos', to = 'centro') => env.call('POST', '/api/routes', { originId: `prueba-${from}`, destinationId: `prueba-${to}`, date });

test('dos caminos entre Ramos Mejía e Ituzaingó: cada uno con su duración, sus km y su precio; el peaje se cobra una vez', async () => {
  const r = await routes('2026-12-14');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const [auto, internas] = r.data.options.map((o) => o.quote);
  assert.equal(r.data.options.length, 2);
  assert.match(auto.routeLabel, /^Por autopista/);
  assert.equal(internas.routeLabel, 'Por calles internas');
  assert.equal(auto.durationMin, 27);
  assert.equal(internas.durationMin, 37);
  assert.equal(auto.trip, Math.round(13.9 * auto.ratePerKm));
  assert.equal(internas.trip, Math.round(11.9 * internas.ratePerKm));
  assert.equal(auto.tolls.length, 1, 'un solo cruce de peaje');
  assert.equal(auto.toll, 1200);
  assert.equal(auto.total, auto.trip + 1200);
  assert.equal(internas.toll, 0);
  assert.equal(internas.total, internas.trip);
});

test('8:30 con otra reserva a las 9:15 (5 min de margen y 5 min hasta el próximo pasajero): por autopista entra (9:07), por internas no (9:17)', async () => {
  const date = '2026-12-15';
  // Reserva de las 9:15 que busca en la Municipalidad (a 5 min del destino).
  const q = await env.call('POST', '/api/chofer/cotizar', { originId: 'prueba-muni', destinationId: 'prueba-club' }, { cookie });
  const t = await env.call('POST', '/api/chofer/viajes', { date, time: '09:15', name: 'Pasajero de las 9:15', phone: '11 3333 4444', quoteId: q.data.quote.id }, { cookie });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  const r = await routes(date);
  const [auto, internas] = r.data.options;
  assert.ok(auto.availability.slots.some((s) => s.time === '08:30'), 'autopista: 8:30 + 27 + 5 + 5 = 9:07');
  assert.ok(!internas.availability.slots.some((s) => s.time === '08:30'), 'internas: 8:30 + 37 + 5 + 5 = 9:17');

  // Se reserva por autopista: el total cobrado (y enviado al pago) es viaje + peaje, una sola vez.
  const b = await env.call('POST', '/api/bookings', { quoteId: auto.quote.id, date, time: '08:30', name: 'Rosa', phone: '11 2345 6789', passengers: 2 });
  assert.equal(b.status, 201, JSON.stringify(b.data));
  const { rows: [bk] } = await env.db.query('SELECT * FROM bookings WHERE code = $1', [b.data.code]);
  assert.equal(Number(bk.total_ars), auto.quote.trip + 1200);
  assert.equal(Number(bk.toll_ars), 1200);
  assert.match(bk.route_label, /^Por autopista/);
  assert.equal(bk.tolls.length, 1);
  const { rows: [chk] } = await env.db.query('SELECT amount FROM checkouts WHERE booking_id = $1', [bk.id]);
  assert.equal(Number(chk.amount), Number(bk.total_ars));
});

test('peaje sin importe: "a confirmar", no se puede pagar ese camino y se ofrece el que no tiene peaje', async () => {
  const { rows: [p] } = await env.db.query(`SELECT id FROM toll_plazas WHERE source = 'prueba'`);
  await env.call('PUT', `/api/chofer/peajes/${p.id}`, { rates: [] }, { cookie });
  const r = await routes('2026-12-16');
  const [auto, internas] = r.data.options;
  assert.equal(auto.quote.tollPending, true);
  assert.equal(auto.quote.tolls[0].amountLabel, 'Peaje a confirmar');
  assert.equal(internas.quote.tollPending, false);
  const b = await env.call('POST', '/api/bookings', { quoteId: auto.quote.id, date: '2026-12-16', time: '10:00', name: 'Rosa', phone: '11 2345 6789', passengers: 2 });
  assert.equal(b.status, 409);
  assert.equal(b.data.error, 'toll_pending');
  await env.call('PUT', `/api/chofer/peajes/${p.id}`, { rates: [{ direction: 'ambos', amount: 1200 }] }, { cookie });
});

test('importe por sentido y franja horaria (hora pico)', async () => {
  const { rows: [p] } = await env.db.query(`SELECT id FROM toll_plazas WHERE source = 'prueba'`);
  // Ramos Mejía → Ituzaingó va hacia Provincia.
  await env.call('PUT', `/api/chofer/peajes/${p.id}`, { rates: [
    { direction: 'ambos', amount: 1200 },
    { direction: 'hacia_provincia', start: '17:00', end: '20:00', amount: 1500 },
    { direction: 'hacia_capital', start: '07:00', end: '10:00', amount: 1600 },
  ] }, { cookie });
  const r = await routes('2026-12-17');
  const auto = r.data.options[0];
  assert.equal(auto.quote.tollVaries, true);
  const at = async (time) => (await env.call('GET', `/api/quotes/${auto.quote.id}/price?time=${time}`)).data;
  assert.equal((await at('08:30')).toll, 1200, 'a las 8:30 hacia Provincia no es hora pico');
  assert.equal((await at('17:30')).toll, 1500);
  assert.equal(auto.availability.slots.find((s) => s.time === '17:30').total, auto.quote.trip + 1500);
  const back = await routes('2026-12-17', 'centro', 'ramos');
  const toCapital = back.data.options[0];
  assert.equal((await env.call('GET', `/api/quotes/${toCapital.quote.id}/price?time=08:00`)).data.toll, 1600);
  await env.call('PUT', `/api/chofer/peajes/${p.id}`, { rates: [{ direction: 'ambos', amount: 1200 }] }, { cookie });
});

test('pago pendiente y luego aprobado, con dos celulares distintos: cada uno recibe su aviso una sola vez', async () => {
  await env.call('PUT', '/api/chofer/ajustes', { driverPhone: '11 1111 1111' }, { cookie });
  const r = await routes('2026-12-18');
  const b = await env.call('POST', '/api/bookings', { quoteId: r.data.options[0].quote.id, date: '2026-12-18', time: '10:00', name: 'Marta', phone: '11 2222 2222', passengers: 2 });
  assert.equal(b.status, 201);
  const pend = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b)}`, { outcome: 'pending', notifyTimes: 2 });
  assert.equal(pend.status, 200);
  let st = await env.call('GET', `/api/bookings/${b.data.code}?t=${b.data.token}`);
  assert.equal(st.data.paymentStatus, 'pending');
  assert.equal(st.data.demoPayment, true);
  const { rows: none } = await env.db.query('SELECT 1 FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1', [b.data.code]);
  assert.equal(none.length, 0, 'sin avisos mientras el pago está pendiente');

  const ok = await env.call('POST', `/api/demo/bookings/${b.data.code}/settle`, { t: b.data.token, outcome: 'approve' });
  assert.equal(ok.data.outcome, 'confirmed');
  // La consulta de estado (aunque se repita) no genera avisos nuevos.
  await env.call('GET', `/api/bookings/${b.data.code}?t=${b.data.token}`);
  st = await env.call('GET', `/api/bookings/${b.data.code}?t=${b.data.token}`);
  assert.equal(st.data.status, 'confirmed');
  const { rows } = await env.db.query(
    `SELECT n.recipient, n.to_phone, n.status, n.body FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 ORDER BY n.recipient`,
    [b.data.code],
  );
  assert.deepEqual(rows.map((x) => [x.recipient, x.to_phone, x.status]), [
    ['driver', '5491111111111', 'simulated'],
    ['passenger', '5491122222222', 'simulated'],
  ]);
  assert.match(rows[1].body, /^Tu viaje está confirmado/);
  assert.match(rows[1].body, /Camino: Por autopista/);
  assert.match(rows[0].body, /^Tenés un viaje confirmado/);
  assert.match(rows[0].body, /BUSCALO A LAS 10:00 h/);
  assert.match(rows[0].body, /Marta · \+5491122222222/);
});

test('una notificación de pago aprobada que llega tres veces genera una sola confirmación y un aviso por destinatario', async () => {
  const r = await routes('2026-12-19');
  const b = await env.call('POST', '/api/bookings', { quoteId: r.data.options[1].quote.id, date: '2026-12-19', time: '11:00', name: 'Luis', phone: '11 2222 3333', passengers: 2 });
  const res = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b)}`, { outcome: 'approve', notifyTimes: 3 });
  assert.deepEqual(res.data.results, ['confirmed', 'already_confirmed', 'already_confirmed']);
  const { rows } = await env.db.query('SELECT recipient FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1', [b.data.code]);
  assert.equal(rows.length, 2);
});
