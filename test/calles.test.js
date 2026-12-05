// Viaje de Ituzaingó a Ramos Mejía: botones de Waze por tramo, preferencia de peajes y tramos en mal estado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, checkoutIdOf } from './helpers.js';
import { wazeUrl, wazeAppUrl, googleUrl, openWaze, isIOS } from '../public/nav.js';
import { overlapMeters, roadHits } from '../src/roads.js';
import { TEST_PLACES, TEST_ROUTES } from '../src/maps/test-places.js';

let env;
let cookie;
before(async () => {
  env = await startEnv();
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { await env?.stop(); });

const place = (k) => TEST_PLACES.find((p) => p.key === k);
const lerp = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
// Una "cuadra" sobre el camino de 37 min por calles internas (entre sus dos puntos intermedios).
const [v1, v2] = TEST_ROUTES['ramos|centro'][1].via;
const blockFrom = lerp(v2, v1, 0.45);
const blockTo = lerp(v2, v1, 0.5);
const routes = (date) => env.call('POST', '/api/routes', { originId: 'prueba-centro', destinationId: 'prueba-ramos', date });

test('enlaces de Waze: coordenadas con navegación, preferencia de peajes y de calles sin pavimentar', () => {
  const u = new URL(wazeUrl({ lat: -34.6585, lng: -58.6625, label: 'x', avoidTolls: true, avoidUnpaved: true }));
  assert.equal(u.origin + u.pathname, 'https://www.waze.com/ul');
  assert.equal(u.searchParams.get('ll'), '-34.6585,-58.6625');
  assert.equal(u.searchParams.get('navigate'), 'yes');
  assert.equal(u.searchParams.get('avoid_tolls'), 'true');
  assert.equal(u.searchParams.get('avoid_trails'), 'avoid_all');
  const withTolls = new URL(wazeUrl({ lat: -34.6, lng: -58.5, avoidTolls: false, avoidUnpaved: false }));
  assert.equal(withTolls.searchParams.get('avoid_tolls'), 'false');
  assert.equal(withTolls.searchParams.get('avoid_trails'), 'allow');
  // Solo una dirección escrita: búsqueda para revisarla, sin arrancar la navegación.
  const text = new URL(wazeUrl({ lat: null, lng: null, label: 'Belgrano 300, Ramos Mejía' }));
  assert.equal(text.searchParams.get('q'), 'Belgrano 300, Ramos Mejía');
  assert.equal(text.searchParams.get('navigate'), null);
  assert.match(googleUrl({ lat: -34.6, lng: -58.5 }), /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1/);
});

test('una cuadra marcada solo cuenta si el camino la recorre, no si la cruza en una esquina', () => {
  const report = { id: 1, label: 'x', kind: 'pozos', from_lat: blockFrom.lat, from_lng: blockFrom.lng, to_lat: blockTo.lat, to_lng: blockTo.lng };
  const along = [[v2.lat, v2.lng], [v1.lat, v1.lng]];
  assert.ok(overlapMeters(along, report) > 100);
  // Un camino perpendicular que pasa justo por el medio de la cuadra.
  const mid = lerp(blockFrom, blockTo, 0.5);
  const across = [[mid.lat - 0.003, mid.lng - 0.0005], [mid.lat + 0.003, mid.lng + 0.0005]];
  assert.equal(roadHits(across, [report]).length, 0);
  assert.equal(roadHits(along, [report]).length, 1);
});

test('Ituzaingó → Ramos Mejía: marcar una cuadra afecta solo al camino que la atraviesa y recalcula precio y horarios', async () => {
  const before = await routes('2026-12-14');
  const [auto0, internas0] = before.data.options.map((o) => o.quote);
  assert.match(auto0.routeLabel, /^Por autopista/);
  assert.equal(internas0.durationMin, 37);

  const { rows: [rep] } = await env.db.query(
    `INSERT INTO road_reports (label, kind, note, from_label, from_lat, from_lng, to_label, to_lat, to_lng)
     VALUES ('Cuadra de prueba en Haedo', 'pozos', 'pozo grande', 'a', $1, $2, 'b', $3, $4) RETURNING id`,
    [blockFrom.lat, blockFrom.lng, blockTo.lat, blockTo.lng],
  );

  // Pasajero: sigue viendo dos opciones; la de calles internas ahora es la que evita la cuadra (40 min, 12,6 km).
  const after = await routes('2026-12-14');
  const [auto1, internas1] = after.data.options.map((o) => o.quote);
  assert.equal(after.data.options.length, 2);
  assert.equal(auto1.durationMin, 27, 'la autopista no pasa por la cuadra: no cambia');
  assert.equal(auto1.total, auto0.total);
  assert.equal(internas1.durationMin, 40);
  assert.equal(internas1.distanceKm, 12.6);
  assert.equal(internas1.trip, Math.round(12.6 * internas1.ratePerKm));
  assert.equal(internas1.routeLabel, 'Por calles internas');
  assert.equal(JSON.stringify(after.data).includes('pozo'), false, 'el pasajero no ve las marcas del chofer');
  // Horarios con la nueva duración: 19:30 + 40 = 20:10 ya no entra (cierra 20:00); con 37 min tampoco; 19:00 sí.
  assert.ok(after.data.options[1].availability.slots.some((s) => s.time === '19:00'));

  // Chofer: compara los tres caminos y ve qué gana y qué pierde cada uno.
  const cmp = await env.call('POST', '/api/chofer/cotizar', { originId: 'prueba-centro', destinationId: 'prueba-ramos' }, { cookie });
  const byMin = Object.fromEntries(cmp.data.options.map((o) => [o.durationMin, o]));
  assert.equal(byMin[37].roadHits.length, 1);
  assert.ok(byMin[37].compare.some((c) => /Pasa por Cuadra de prueba en Haedo \(pozos\)/.test(c)));
  assert.equal(byMin[40].roadHits.length, 0);
  assert.ok(byMin[40].compare.includes('Evita las cuadras que marcaste'));
  assert.ok(byMin[40].compare.includes('13 min más que el más rápido'));
  assert.equal(byMin[27].roadHits.length, 0);
  assert.match(cmp.data.roadNote, /no significa que esté en buen estado/);
  assert.match(cmp.data.trafficNote, /tránsito/);

  // Se quita la marca: vuelve el camino de 37 min.
  const off = await env.call('POST', `/api/chofer/tramos/${rep.id}/quitar`, {}, { cookie });
  assert.equal(off.data.report.resolved, true);
  assert.equal((await routes('2026-12-14')).data.options[1].quote.durationMin, 37);
});

test('marcar y quitar un tramo desde el panel guarda la fecha y el tipo', async () => {
  const r = await env.call('POST', '/api/chofer/tramos', { fromId: 'prueba-club', toId: 'prueba-estacion', kind: 'lomas', note: 'cinco lomas' }, { cookie });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.report.kindLabel, 'muchas lomas de burro');
  assert.match(r.data.report.label, /Prueba · Club Ituzaingó a Prueba · Estación Ituzaingó/);
  assert.ok(r.data.report.since);
  const bad = await env.call('POST', '/api/chofer/tramos', { fromId: 'prueba-club', toId: 'prueba-club', kind: 'pozos' }, { cookie });
  assert.equal(bad.status, 422);
  const list = await env.call('GET', '/api/chofer/tramos', undefined, { cookie });
  assert.equal(list.data.reports.filter((x) => !x.resolved).length, 1);
  await env.call('POST', `/api/chofer/tramos/${r.data.report.id}/quitar`, {}, { cookie });
});

test('la agenda guarda el camino pagado: sin peaje → Waze evitando peajes; con autopista → peajes permitidos', async () => {
  const date = '2026-12-16';
  const r = await routes(date);
  const [auto, internas] = r.data.options;
  const b1 = await env.call('POST', '/api/bookings', { quoteId: internas.quote.id, date, time: '09:00', name: 'Sin peaje', phone: '11 2222 1111', passengers: 2 });
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b1)}`, { outcome: 'approve' });
  const b2 = await env.call('POST', '/api/bookings', { quoteId: auto.quote.id, date, time: '15:00', name: 'Con peaje', phone: '11 2222 3333', passengers: 2 });
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b2)}`, { outcome: 'approve' });
  const ag = await env.call('GET', `/api/chofer/agenda?date=${date}`, undefined, { cookie });
  const [t1, t2] = ag.data.trips;
  // Tramo 1: búsqueda en Ituzaingó Centro; tramo 2: destino en Ramos Mejía.
  assert.deepEqual([t1.originLat, t1.originLng], [place('centro').lat, place('centro').lng]);
  assert.deepEqual([t1.destLat, t1.destLng], [place('ramos').lat, place('ramos').lng]);
  assert.equal(t1.tollFree, true);
  assert.equal(t1.routeLabel, 'Por calles internas');
  assert.equal(t2.tollFree, false);
  assert.match(t2.routeLabel, /^Por autopista/);
  assert.equal(new URL(wazeUrl({ lat: t1.destLat, lng: t1.destLng, avoidTolls: t1.tollFree === true })).searchParams.get('avoid_tolls'), 'true');
  assert.equal(new URL(wazeUrl({ lat: t2.destLat, lng: t2.destLng, avoidTolls: t2.tollFree === true })).searchParams.get('avoid_tolls'), 'false');
  // Preferencias de Nicolás para ir a buscar al pasajero.
  const s = await env.call('PUT', '/api/chofer/ajustes', { pickupAvoidTolls: true, avoidUnpaved: false }, { cookie });
  assert.equal(s.data.pickupAvoidTolls, true);
  assert.equal(s.data.avoidUnpaved, false);
});

test('iPhone: se abre la app con waze:// y, si no está instalada, la web de Waze', async () => {
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  assert.equal(isIOS(ua, 5), true);
  assert.equal(isIOS('Mozilla/5.0 (Linux; Android 14)', 5), false);
  const o = { lat: -34.642, lng: -58.565, avoidTolls: true };
  assert.equal(wazeAppUrl(o).split('?')[0], 'waze://');
  assert.equal(new URLSearchParams(wazeAppUrl(o).split('?')[1]).get('ll'), '-34.642,-58.565');

  const run = (appOpens) => {
    const visited = [];
    let timer;
    const doc = { hidden: false, addEventListener() {}, removeEventListener() {} };
    const win = {
      location: { set href(v) { visited.push(v); if (appOpens && v.startsWith('waze://')) doc.hidden = true; } },
      addEventListener() {},
      setTimeout: (fn) => { timer = fn; },
    };
    let prevented = false;
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua, maxTouchPoints: 5 }, configurable: true });
    try { openWaze({ preventDefault: () => { prevented = true; } }, o, { win, doc }); } finally {
      if (saved) Object.defineProperty(globalThis, 'navigator', saved); else delete globalThis.navigator;
    }
    timer();
    return { visited, prevented };
  };
  const installed = run(true);
  assert.equal(installed.prevented, true);
  assert.deepEqual(installed.visited.map((v) => v.split('?')[0]), ['waze://']);
  const missing = run(false);
  assert.deepEqual(missing.visited.map((v) => v.split('?')[0]), ['waze://', 'https://www.waze.com/ul']);
});
