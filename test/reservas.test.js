import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, checkoutIdOf } from './helpers.js';
import { setNow } from '../src/time.js';
import { normalizeArPhone } from '../src/bookings.js';

let env;
before(async () => { env = await startEnv(); });
after(async () => { await env.stop(); });

const resetNow = () => setNow('2026-12-02T15:00:00Z');

test('teléfonos argentinos se normalizan para WhatsApp', () => {
  assert.equal(normalizeArPhone('11 2345 6789'), '5491123456789');
  assert.equal(normalizeArPhone('011 15 2345-6789'), '5491123456789');
  assert.equal(normalizeArPhone('+54 9 223 455 1234'), '5492234551234');
  assert.equal(normalizeArPhone('0223 15 455 1234'), '5492234551234');
  assert.equal(normalizeArPhone('1234'), null);
});

test('el calendario público solo muestra disponibilidad, sin datos de pasajeros', async () => {
  const cal = await env.call('GET', '/api/calendar?month=2026-12');
  assert.equal(cal.status, 200);
  const d = Object.fromEntries(cal.data.days.map((x) => [x.date, x.status]));
  assert.equal(d['2026-12-01'], 'past');
  assert.equal(d['2026-12-03'], 'available'); // jueves
  assert.equal(d['2026-12-06'], 'closed'); // domingo, no se trabaja
  const slots = await env.call('GET', '/api/slots?date=2026-12-02');
  // Hoy a las 12:00 con 60 min de anticipación: 08:00–12:00 ya pasaron.
  assert.equal(slots.data.slots.find((s) => s.time === '12:00').status, 'past');
  assert.equal(slots.data.slots.find((s) => s.time === '13:00').status, 'free');
  for (const s of slots.data.slots) assert.deepEqual(Object.keys(s).sort(), ['status', 'time']);
});

test('reserva exitosa: cotización en el servidor, pago aprobado, confirmación y un aviso por destinatario', async () => {
  resetNow();
  const { quote, booking } = await env.hold({ date: '2026-12-03', time: '09:00' });
  assert.equal(quote.fit.ok, true);
  assert.equal(quote.quote.total, Math.round(quote.quote.distanceKm * 1000));
  assert.equal(booking.status, 201);
  assert.ok(booking.data.checkoutUrl.startsWith('/demo/pago/'));

  // Mientras paga, el horario aparece ocupado.
  let slots = await env.call('GET', '/api/slots?date=2026-12-03');
  assert.equal(slots.data.slots.find((s) => s.time === '09:00').status, 'busy');

  const view1 = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(view1.data.status, 'hold');
  assert.equal(view1.data.holdExpiresLabel, '12:15');

  const pay = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(booking)}`, { outcome: 'approve' });
  assert.deepEqual(pay.data.results, ['confirmed']);

  const view = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(view.data.status, 'confirmed');
  assert.equal(view.data.paymentStatus, 'approved');
  assert.equal(view.data.total, quote.quote.total);

  const { rows } = await env.db.query(
    `SELECT n.recipient, n.status, n.attempts, n.body FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 ORDER BY recipient`,
    [booking.data.code],
  );
  assert.deepEqual(rows.map((r) => [r.recipient, r.status, r.attempts]), [['driver', 'failed', 1], ['passenger', 'simulated', 1]]);
  // El aviso del chofer falla porque todavía no cargó su celular; la reserva sigue confirmada.
  assert.match(rows[1].body, new RegExp(booking.data.code));
  assert.match(rows[0].body, /Rosa Pérez/);

  // Sin token no se ven los datos.
  const noToken = await env.call('GET', `/api/bookings/${booking.data.code}`);
  assert.equal(noToken.status, 404);
});

test('una notificación de pago recibida dos veces genera una sola reserva y un solo aviso por destinatario', async () => {
  resetNow();
  await env.db.query(`UPDATE settings SET driver_phone = '5491155550000'`); // termina en 0000 → falla en demo
  const { booking } = await env.hold({ date: '2026-12-03', time: '15:00' });
  const pay = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(booking)}`, { outcome: 'approve', notifyTimes: 3 });
  assert.deepEqual(pay.data.results, ['confirmed', 'already_confirmed', 'already_confirmed']);
  const { rows } = await env.db.query(
    `SELECT n.recipient, n.status, n.attempts FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 ORDER BY recipient`,
    [booking.data.code],
  );
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.attempts === 1));
  const { rows: pays } = await env.db.query(`SELECT count(*)::int AS n FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE b.code = $1`, [booking.data.code]);
  assert.equal(pays[0].n, 1);

  // Falla el aviso al chofer: la reserva sigue confirmada y se puede reintentar sin duplicar.
  const driverMsg = (await env.db.query(`SELECT n.id FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 AND recipient = 'driver'`, [booking.data.code])).rows[0];
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await env.db.query(`UPDATE settings SET driver_phone = '5491155551234'`);
  const r1 = await env.call('POST', `/api/chofer/mensajes/${driverMsg.id}/reintentar`, {}, { cookie });
  assert.equal(r1.data.status, 'simulated');
  const r2 = await env.call('POST', `/api/chofer/mensajes/${driverMsg.id}/reintentar`, {}, { cookie });
  assert.equal(r2.data.status, 'not_retryable');
  const passengerMsg = (await env.db.query(`SELECT n.id FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 AND recipient = 'passenger'`, [booking.data.code])).rows[0];
  const r3 = await env.call('POST', `/api/chofer/mensajes/${passengerMsg.id}/reintentar`, {}, { cookie });
  assert.equal(r3.data.status, 'not_retryable');
  const view = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(view.data.status, 'confirmed');
});

test('dos pasajeros intentan reservar horarios superpuestos al mismo tiempo: solo uno retiene la franja', async () => {
  resetNow();
  const date = '2026-12-04';
  const qa = await env.call('POST', '/api/quote', { originId: 'demo-1', destinationId: 'demo-9', date, time: '10:00' }); // ~60 min
  const qb = await env.call('POST', '/api/quote', { originId: 'demo-3', destinationId: 'demo-4', date, time: '11:00' });
  assert.ok(qa.data.fit.ok && qb.data.fit.ok);
  const [a, b] = await Promise.all([
    env.call('POST', '/api/bookings', { quoteId: qa.data.quote.id, date, time: '10:00', name: 'Ana', phone: '11 1111 2222', passengers: 2 }),
    env.call('POST', '/api/bookings', { quoteId: qb.data.quote.id, date, time: '11:00', name: 'Beto', phone: '11 3333 4444', passengers: 2 }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const loser = a.status === 409 ? a : b;
  assert.equal(loser.data.error, 'not_available');
  assert.ok(loser.data.suggestions.length > 0);

  // Seis personas tocan "Pagar" a la vez para el mismo horario: una sola retención.
  const qs = await Promise.all(Array.from({ length: 6 }, () => env.call('POST', '/api/quote', { originId: 'demo-5', destinationId: 'demo-6', date, time: '16:00' })));
  const many = await Promise.all(qs.map((q, i) => env.call('POST', '/api/bookings', { quoteId: q.data.quote.id, date, time: '16:00', name: `Persona ${i}`, phone: '11 1234 5678', passengers: 2 })));
  assert.equal(many.filter((r) => r.status === 201).length, 1);
  assert.equal(many.filter((r) => r.status === 409).length, 5);

  // Aunque se saltee la app, la base de datos rechaza la superposición.
  const { rows: [held] } = await env.db.query(`SELECT * FROM bookings WHERE status = 'hold' AND start_at::date = '2026-12-04' ORDER BY start_at LIMIT 1`);
  await assert.rejects(
    env.db.query(
      `INSERT INTO bookings (code, access_token, source, status, start_at, end_at, occupied, passenger_name, passenger_phone, origin_label, dest_label, duration_min, total_ars, margin_min)
       VALUES ('ZZZZZZ','t','web','confirmed',$1,$2,tstzrange($1,$2),'x','x','x','x',30,1,0)`,
      [new Date(held.start_at.getTime() + 10 * 60000), new Date(held.start_at.getTime() + 40 * 60000)],
    ),
    (err) => err.code === '23P01',
  );
});

test('un viaje demasiado largo para el hueco elegido ofrece horarios cercanos que sí sirven', async () => {
  resetNow();
  const date = '2026-12-05'; // sábado
  // Un viaje confirmado a las 12:00 deja libre 08:00–12:00.
  const first = await env.hold({ date, time: '12:00', destinationId: 'demo-4' });
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(first.booking)}`, { outcome: 'approve' });

  // A Mar del Plata (~5 h) a las 10:00: no llega al viaje de las 12:00.
  const q = await env.call('POST', '/api/quote', { originId: 'demo-2', destinationId: 'demo-21', date, time: '10:00' });
  assert.equal(q.status, 200);
  assert.ok(q.data.quote.durationMin > 240);
  assert.equal(q.data.fit.ok, false);
  assert.equal(q.data.fit.reason, 'next_conflict');
  assert.ok(q.data.fit.suggestions.length > 0);
  // La sugerencia realmente sirve: se puede reservar.
  const s = q.data.fit.suggestions[0];
  const b = await env.call('POST', '/api/bookings', { quoteId: q.data.quote.id, date: s.date, time: s.time, name: 'Carlos', phone: '11 5555 6666', passengers: 2 });
  assert.equal(b.status, 201);

  // Salir a las 19:00 un viaje de 5 h termina fuera del horario de trabajo.
  const late = await env.call('POST', '/api/quote', { originId: 'demo-2', destinationId: 'demo-21', date: '2026-12-08', time: '19:00' });
  assert.equal(late.data.fit.reason, 'too_long');

  // Y si igual intenta reservar ese horario, el servidor lo vuelve a verificar.
  const forced = await env.call('POST', '/api/bookings', { quoteId: q.data.quote.id, date, time: '10:00', name: 'Carlos', phone: '11 5555 6666', passengers: 2 });
  assert.equal(forced.status, 409);
});

test('pago pendiente y luego rechazado: se puede reintentar sin cargar todo de nuevo', async () => {
  resetNow();
  const { booking } = await env.hold({ date: '2026-12-07', time: '09:00' });
  const p1 = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(booking)}`, { outcome: 'pending' });
  assert.deepEqual(p1.data.results, ['pending']);
  let v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(v.data.status, 'hold');
  assert.equal(v.data.paymentStatus, 'pending');

  // Mientras hay un pago pendiente no se ofrece pagar de nuevo.
  const early = await env.call('POST', `/api/bookings/${booking.data.code}/retry`, { t: booking.data.token });
  assert.equal(early.data.error, 'payment_pending');

  // Mercado Pago informa luego que fue rechazado.
  const settle = await env.call('POST', `/api/demo/bookings/${booking.data.code}/settle`, { t: booking.data.token, outcome: 'reject' });
  assert.equal(settle.data.outcome, 'rejected');
  v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(v.data.status, 'hold');
  assert.equal(v.data.paymentStatus, 'rejected');

  // Reintento: mismo viaje, mismo precio, nuevo checkout.
  const retry = await env.call('POST', `/api/bookings/${booking.data.code}/retry`, { t: booking.data.token });
  assert.equal(retry.status, 200);
  const chk2 = retry.data.checkoutUrl.split('/').pop();
  assert.notEqual(chk2, checkoutIdOf(booking));
  const p2 = await env.call('POST', `/api/demo/checkout/${chk2}`, { outcome: 'approve' });
  assert.deepEqual(p2.data.results, ['confirmed']);
  v = await env.call('GET', `/api/bookings/${booking.data.code}?t=${booking.data.token}`);
  assert.equal(v.data.status, 'confirmed');
});

test('la retención vence sin pago y libera la franja; un pago tardío con la franja ocupada queda para resolver', async () => {
  resetNow();
  const date = '2026-12-09';
  const a = await env.hold({ date, time: '10:00', name: 'Ana' });
  // Pasan 16 minutos sin pagar.
  setNow('2026-12-02T15:16:00Z');
  let slots = await env.call('GET', `/api/slots?date=${date}`);
  assert.equal(slots.data.slots.find((s) => s.time === '10:00').status, 'free');
  const va = await env.call('GET', `/api/bookings/${a.booking.data.code}?t=${a.booking.data.token}`);
  assert.equal(va.data.status, 'expired');

  // Otra persona toma la franja y paga.
  const b = await env.hold({ date, time: '10:00', name: 'Beto', phone: '11 9999 8888' });
  assert.equal(b.booking.status, 201);
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b.booking)}`, { outcome: 'approve' });

  // Llega tarde el pago aprobado de la primera persona.
  const late = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(a.booking)}`, { outcome: 'approve', notifyTimes: 2 });
  assert.deepEqual(late.data.results, ['conflict', 'already_conflict']);
  const vLate = await env.call('GET', `/api/bookings/${a.booking.data.code}?t=${a.booking.data.token}`);
  assert.equal(vLate.data.status, 'conflict');
  const { rows: confirmed } = await env.db.query(`SELECT passenger_name FROM bookings WHERE status = 'confirmed' AND start_at::date = $1`, [date]);
  assert.deepEqual(confirmed.map((r) => r.passenger_name), ['Beto']);
  const { rows: notes } = await env.db.query(
    `SELECT recipient, kind FROM notifications n JOIN bookings b ON b.id = n.booking_id WHERE b.code = $1 ORDER BY recipient`,
    [a.booking.data.code],
  );
  assert.deepEqual(notes.map((n) => `${n.recipient}:${n.kind}`), ['driver:conflict', 'passenger:conflict']);

  // Aparece en el panel para revisar.
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const rev = await env.call('GET', '/api/chofer/revisar', undefined, { cookie });
  assert.ok(rev.data.bookings.some((x) => x.code === a.booking.data.code));

  // Pago tardío con la franja todavía libre: se confirma.
  resetNow();
  const c = await env.hold({ date, time: '15:00', name: 'Clara' });
  setNow('2026-12-02T15:30:00Z');
  const lateOk = await env.call('POST', `/api/demo/checkout/${checkoutIdOf(c.booking)}`, { outcome: 'approve' });
  assert.deepEqual(lateOk.data.results, ['confirmed']);
});

test('un cambio de tarifa no modifica un viaje ya cotizado o reservado', async () => {
  resetNow();
  const q = await env.call('POST', '/api/quote', { originId: 'demo-1', destinationId: 'demo-3', date: '2026-12-10', time: '10:00' });
  await env.db.query('UPDATE settings SET rate_per_km = 5000');
  const b = await env.call('POST', '/api/bookings', { quoteId: q.data.quote.id, date: '2026-12-10', time: '10:00', name: 'Dora', phone: '11 2222 3333', passengers: 2 });
  const v = await env.call('GET', `/api/bookings/${b.data.code}?t=${b.data.token}`);
  assert.equal(v.data.total, q.data.quote.total);
  assert.equal(v.data.rateLabel, '$1.000');
  await env.db.query('UPDATE settings SET rate_per_km = 1000');
});

test('direcciones imprecisas o iguales devuelven qué corregir', async () => {
  const r1 = await env.call('POST', '/api/quote', { originId: 'demo-sin-altura', destinationId: 'demo-2', date: '2026-12-10', time: '10:00' });
  assert.equal(r1.status, 422);
  assert.equal(r1.data.field, 'origin');
  assert.match(r1.data.message, /altura/);
  const r2 = await env.call('POST', '/api/quote', { originId: 'demo-2', destinationId: 'demo-2', date: '2026-12-10', time: '10:00' });
  assert.equal(r2.data.error, 'same_place');
  const r3 = await env.call('POST', '/api/quote', { destinationId: 'demo-2', date: '2026-12-10', time: '10:00' });
  assert.equal(r3.data.field, 'origin');
});

test('panel del chofer: protegido, viajes telefónicos ocupan disponibilidad, bloqueos y ajustes', async () => {
  resetNow();
  assert.equal((await env.call('GET', '/api/chofer/hoy')).status, 401);
  assert.equal((await env.call('POST', '/api/chofer/login', { password: 'mala' })).status, 401);
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const auth = { cookie };

  const trip = await env.call('POST', '/api/chofer/viajes', { date: '2026-12-11', time: '09:00', name: 'Elsa', phone: '11 4444 5555', origin: 'Calle 1', destination: 'Calle 2', durationMin: 90, total: 20000 }, auth);
  assert.equal(trip.status, 201);
  let slots = await env.call('GET', '/api/slots?date=2026-12-11');
  assert.equal(slots.data.slots.find((s) => s.time === '10:00').status, 'busy');
  assert.equal(slots.data.slots.find((s) => s.time === '11:00').status, 'free');
  const overlap = await env.call('POST', '/api/chofer/viajes', { date: '2026-12-11', time: '10:00', name: 'Xavier', phone: '11 4444 5555', origin: 'a', destination: 'b', durationMin: 30, total: 1 }, auth);
  assert.equal(overlap.status, 409);

  const blk = await env.call('POST', '/api/chofer/bloqueos', { date: '2026-12-11', allDay: false, start: '14:00', end: '16:00', reason: 'Médico' }, auth);
  assert.equal(blk.status, 201);
  slots = await env.call('GET', '/api/slots?date=2026-12-11');
  assert.equal(slots.data.slots.find((s) => s.time === '14:00').status, 'blocked');
  await env.call('POST', '/api/chofer/bloqueos', { date: '2026-12-14', allDay: true }, auth);
  const cal = await env.call('GET', '/api/calendar?month=2026-12');
  assert.equal(cal.data.days.find((d) => d.date === '2026-12-14').status, 'closed');

  const set = await env.call('PUT', '/api/chofer/ajustes', { ratePerKm: 1500, marginMin: 30, driverPhone: '11 6666 7777' }, auth);
  assert.equal(set.data.ratePerKm, 1500);
  assert.equal(set.data.driverPhone, '5491166667777');
  const bad = await env.call('PUT', '/api/chofer/ajustes', { ratePerKm: -1 }, auth);
  assert.equal(bad.status, 400);

  const hours = await env.call('PUT', '/api/chofer/horarios', { hours: [{ weekday: 1, start: '09:00', end: '13:00' }, { weekday: 1, start: '15:00', end: '19:00' }] }, auth);
  assert.equal(hours.data.hours.length, 2);
  const mon = await env.call('GET', '/api/slots?date=2026-12-14');
  assert.ok(mon.data.slots.every((s) => s.status === 'blocked'));
  const tue = await env.call('GET', '/api/slots?date=2026-12-15');
  assert.equal(tue.data.slots.length, 0); // martes sin horario

  const today = await env.call('GET', '/api/chofer/hoy', undefined, auth);
  assert.equal(today.status, 200);
  assert.ok('next' in today.data);
});
