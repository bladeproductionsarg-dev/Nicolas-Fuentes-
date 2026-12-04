// Traspaso de la base (Render → Neon): se copia todo una sola vez y no se pisa una base con reservas.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, checkoutIdOf } from './helpers.js';
import { createPool, migrate } from '../src/db.js';
import { copyDatabase } from '../src/db-copy.js';

let env;
let cookie;
before(async () => {
  env = await startEnv();
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  // Datos de todo tipo: reservas pagadas, viaje cargado a mano, peaje con importe, calle marcada, bloqueo.
  const r = await env.call('POST', '/api/routes', { originId: 'prueba-ramos', destinationId: 'prueba-centro', date: '2026-12-14' });
  const b = await env.call('POST', '/api/bookings', { quoteId: r.data.options[0].quote.id, date: '2026-12-14', time: '10:00', name: 'Rosa', phone: '11 2345 6789' });
  await env.call('POST', `/api/demo/checkout/${checkoutIdOf(b)}`, { outcome: 'approve' });
  const q = await env.call('POST', '/api/chofer/cotizar', { originId: 'prueba-cerca', destinationId: 'prueba-club' }, { cookie });
  await env.call('POST', '/api/chofer/viajes', { date: '2026-12-15', time: '09:00', name: 'Ana', phone: '11 3333 4444', quoteId: q.data.quote.id }, { cookie });
  await env.call('POST', '/api/chofer/tramos', { fromId: 'prueba-club', toId: 'prueba-estacion', kind: 'pozos' }, { cookie });
  await env.call('POST', '/api/chofer/bloqueos', { date: '2026-12-20', allDay: true }, { cookie });
  await env.call('PUT', '/api/chofer/ajustes', { ratePerKm: 1100, businessName: 'Viajes Nicolás Fuentes' }, { cookie });
});
after(async () => { await env?.stop(); });

test('copia todas las tablas, conserva los contadores y no vuelve a copiar', async () => {
  await env.pg.createDatabase('neon');
  const target = createPool(env.pgUrl('neon'));
  try {
    await migrate(target);
    const r = await copyDatabase(env.db, target);
    assert.equal(r.copied, true);
    for (const t of ['settings', 'weekly_hours', 'blocks', 'quotes', 'bookings', 'checkouts', 'payments', 'notifications', 'toll_plazas', 'toll_booths', 'toll_rates', 'road_reports']) {
      const a = (await env.db.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
      const b = (await target.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
      assert.equal(b, a, `tabla ${t}`);
    }
    const s = (await target.query('SELECT business_name, rate_per_km FROM settings WHERE id = 1')).rows[0];
    assert.equal(s.business_name, 'Viajes Nicolás Fuentes');
    assert.equal(s.rate_per_km, 1100);
    const bk = (await target.query(`SELECT passenger_name, status, occupied, tolls, route_label FROM bookings ORDER BY start_at`)).rows;
    assert.deepEqual(bk.map((x) => [x.passenger_name, x.status]), [['Rosa', 'confirmed'], ['Ana', 'confirmed']]);
    assert.ok(bk[0].occupied && bk[0].route_label);
    // Los ids automáticos siguen después de los copiados.
    const before = (await target.query('SELECT max(id) AS m FROM road_reports')).rows[0].m;
    const ins = (await target.query(`INSERT INTO road_reports (label, kind, from_label, from_lat, from_lng, to_label, to_lat, to_lng) VALUES ('x','otro','a',0,0,'b',0,0.001) RETURNING id`)).rows[0].id;
    assert.equal(ins, before + 1);
    // Segundo arranque: no se copia de nuevo.
    assert.deepEqual(await copyDatabase(env.db, target), { copied: false, reason: 'ya_copiada' });
  } finally {
    await target.end();
  }
});

test('nunca pisa una base nueva que ya tiene reservas', async () => {
  await env.pg.createDatabase('otra');
  const target = createPool(env.pgUrl('otra'));
  try {
    await migrate(target);
    const r = await copyDatabase(env.db, target);
    assert.equal(r.copied, true);
    await target.query('DELETE FROM db_copy_log');
    assert.deepEqual(await copyDatabase(env.db, target), { copied: false, reason: 'destino_con_reservas' });
  } finally {
    await target.end();
  }
});

test('la dirección de Neon con channel_binding funciona', () => {
  const pool = createPool('postgresql://u:p@ep-x.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require');
  assert.equal(pool.options.connectionString, 'postgresql://u:p@ep-x.us-east-1.aws.neon.tech/neondb?sslmode=require');
  assert.ok(pool.options.ssl);
  pool.end();
});
