// Turnos calculados por recorrido, con los lugares de prueba de Ituzaingó y sus tiempos fijos
// (ver src/maps/test-places.js). Reproducen los ejemplos que pidió Nicolás.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.js';

let env;
let cookie;
after(async () => { await env?.stop(); });

const DAY_A = '2026-12-10'; // jueves: solo el viaje de las 8:00
const DAY_B = '2026-12-11'; // viernes: viajes de las 8:00 y de las 9:00
const DAY_EMPTY = '2026-12-14'; // lunes sin viajes

async function driverTrip(date, time, from, to) {
  const q = await env.call('POST', '/api/chofer/cotizar', { originId: `prueba-${from}`, destinationId: `prueba-${to}` }, { cookie });
  assert.equal(q.status, 200, JSON.stringify(q.data));
  const t = await env.call('POST', '/api/chofer/viajes', { date, time, name: 'Ejemplo', phone: '11 2345 6789', quoteId: q.data.quote.id, paymentStatus: 'cash' }, { cookie });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  return t.data;
}

async function slotsFor(date, from, to, time) {
  const r = await env.call('POST', '/api/quote', { originId: `prueba-${from}`, destinationId: `prueba-${to}`, date, ...(time ? { time } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { times: r.data.availability.slots.map((s) => s.time), data: r.data };
}

before(async () => {
  env = await startEnv();
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  await driverTrip(DAY_A, '08:00', 'ana', 'muni'); // 8:00 → 8:10 en la Municipalidad
  await driverTrip(DAY_B, '08:00', 'ana', 'muni');
  await driverTrip(DAY_B, '09:00', 'estacion', 'udaondo'); // ya reservado a las 9:00 en la Estación
});

test('la duración es la real en minutos (un viaje de 10 minutos dura 10)', async () => {
  const { data } = await slotsFor(DAY_EMPTY, 'ana', 'muni');
  assert.equal(data.quote.durationMin, 10);
});

test('búsqueda cercana: 8:10 + 5 de margen + 10 de manejo = 8:25 → se ofrece las 8:30', async () => {
  const { times } = await slotsFor(DAY_A, 'cerca', 'club');
  assert.ok(!times.includes('08:00'), 'a las 8:00 está con el otro pasajero');
  assert.ok(times.includes('08:30'));
});

test('búsqueda lejana: 8:10 + 5 + 25 = 8:40 → desaparece las 8:30 y se ofrece las 9:00', async () => {
  const { times } = await slotsFor(DAY_A, 'lejos', 'club');
  assert.ok(!times.includes('08:30'));
  assert.ok(times.includes('09:00'));
});

test('conflicto con el viaje siguiente: 8:30 + 20 + 5 + 15 = 9:10 → se descarta las 8:30 y se respeta la reserva de las 9:00', async () => {
  const { times, data } = await slotsFor(DAY_B, 'cerca', 'hospital', '08:30');
  assert.ok(!times.includes('08:30'));
  assert.ok(!times.includes('09:00'), 'a las 9:00 ya hay otro pasajero');
  assert.ok(times.includes('09:30'), '9:10 + 5 + 15 = 9:30');
  assert.equal(data.fit.ok, false);
  assert.equal(data.fit.reason, 'next_conflict');
  assert.ok(data.fit.suggestions.some((s) => s.time === '09:30'));
});

test('llegada exacta: 8:30 + 15 + 5 + 10 = 9:00 en punto → el turno es válido', async () => {
  const { times } = await slotsFor(DAY_B, 'cerca', 'club');
  assert.ok(times.includes('08:30'));
});

test('primer viaje del día: inicio de jornada 8:00 + 15 min desde la base → desde las 8:30', async () => {
  const { times } = await slotsFor(DAY_EMPTY, 'cerca', 'club');
  assert.ok(!times.includes('08:00'));
  assert.equal(times[0], '08:30');
});

test('último viaje: tiene que terminar dentro de la jornada (cierra 20:00)', async () => {
  // Pasajero lejano → Club: 15 min (tiempo de prueba por defecto). 19:30 → 19:45 entra.
  const { times } = await slotsFor(DAY_EMPTY, 'lejos', 'club');
  assert.ok(times.includes('19:30'));
  await env.call('PUT', '/api/chofer/horarios', { hours: [1, 2, 3, 4, 5, 6].map((wd) => ({ weekday: wd, start: '08:00', end: '19:40' })) }, { cookie });
  const later = await slotsFor(DAY_EMPTY, 'lejos', 'club');
  assert.ok(!later.times.includes('19:30'), '19:30 + 15 = 19:45, después del cierre');
  await env.call('PUT', '/api/chofer/horarios', { hours: [1, 2, 3, 4, 5, 6].map((wd) => ({ weekday: wd, start: '08:00', end: '20:00' })) }, { cookie });
});

test('el margen se configura en Mi agenda y se aplica una vez por viaje', async () => {
  const set = (m) => env.call('PUT', '/api/chofer/ajustes', { marginMin: m }, { cookie });
  assert.equal((await set(10)).status, 200);
  assert.ok((await slotsFor(DAY_A, 'cerca', 'club')).times.includes('08:30'), '8:10 + 10 + 10 = 8:30 justo');
  await set(11);
  assert.ok(!(await slotsFor(DAY_A, 'cerca', 'club')).times.includes('08:30'));
  await set(5);
});

test('sin lugar en el día: se ofrece el próximo día compatible con el mismo recorrido', async () => {
  const blk = await env.call('POST', '/api/chofer/bloqueos', { date: '2026-12-15', allDay: true }, { cookie });
  assert.equal(blk.status, 201);
  const { times, data } = await slotsFor('2026-12-15', 'cerca', 'club');
  assert.equal(times.length, 0);
  assert.equal(data.availability.next.date, '2026-12-16');
  assert.equal(data.availability.next.time, '08:30');
});

test('dos pasajeros reservan a la vez viajes incompatibles a horas distintas: solo uno retiene el turno', async () => {
  const date = '2026-12-12'; // sábado sin viajes
  // Solos, los dos entran. Juntos no: 8:30 + 20 + 5 + 15 = 9:10 > 9:00.
  const a = await slotsFor(date, 'cerca', 'hospital');
  const b = await slotsFor(date, 'estacion', 'udaondo');
  assert.ok(a.times.includes('08:30') && b.times.includes('09:00'));
  const [ra, rb] = await Promise.all([
    env.call('POST', '/api/bookings', { quoteId: a.data.quote.id, date, time: '08:30', name: 'Pasajera A', phone: '11 2345 6789', passengers: 2 }),
    env.call('POST', '/api/bookings', { quoteId: b.data.quote.id, date, time: '09:00', name: 'Pasajero B', phone: '11 2345 6788', passengers: 2 }),
  ]);
  const statuses = [ra.status, rb.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const loser = ra.status === 409 ? ra : rb;
  assert.equal(loser.data.error, 'not_available');
});

test('al pagar se revalida contra la agenda vigente', async () => {
  const date = '2026-12-16';
  const p = await slotsFor(date, 'cerca', 'hospital');
  assert.ok(p.times.includes('08:30'));
  // Mientras tanto, el chofer carga un viaje a las 9:00 en la Estación.
  await driverTrip(date, '09:00', 'estacion', 'udaondo');
  const r = await env.call('POST', '/api/bookings', { quoteId: p.data.quote.id, date, time: '08:30', name: 'Rosa', phone: '11 2345 6789', passengers: 2 });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'not_available');
  assert.ok(r.data.suggestions.length > 0);
});

test('colchón por contratiempos: +40 % con mínimo de 5 min sobre los tiempos del mapa (no sobre los de prueba)', async () => {
  const set = (body) => env.call('PUT', '/api/chofer/ajustes', body, { cookie });
  assert.equal((await set({ bufferPct: 40, bufferMin: 5 })).status, 200);
  // Direcciones de demostración: el mapa da un tiempo y se le suma el colchón.
  const r = await env.call('POST', '/api/quote', { originId: 'demo-1', destinationId: 'demo-4', date: DAY_EMPTY });
  const { driveMin, durationMin } = r.data.quote;
  assert.equal(durationMin, driveMin + Math.max(5, Math.ceil(driveMin * 0.4)));
  // Los lugares de prueba conservan sus tiempos exactos (los ejemplos siguen dando igual).
  assert.equal((await slotsFor(DAY_EMPTY, 'ana', 'muni')).data.quote.durationMin, 10);
  assert.ok((await slotsFor(DAY_A, 'cerca', 'club')).times.includes('08:30'));
  await set({ bufferPct: 0, bufferMin: 0 });
});
