// Entorno de pruebas: PostgreSQL embebido real (para probar la restricción anti-superposición)
// y la app levantada en un puerto libre.
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createPool, migrate } from '../src/db.js';
import { createApp } from '../src/app.js';
import { setNow } from '../src/time.js';
import { createPush } from '../src/push.js';

export async function startEnv({ cfgOverrides = {}, payments, mpFetch, messenger, maps, pushSend } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'reservas-test-'));
  fs.chmodSync(base, 0o777);
  const port = 20000 + crypto.randomInt(20000);
  const pg = new EmbeddedPostgres({ databaseDir: path.join(base, 'pg'), user: 'test', password: 'test', port, persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('reservas');
  const db = createPool(`postgres://test:test@localhost:${port}/reservas`);
  await migrate(db);
  // Las pruebas usan los proveedores que reciben; el pago simulado se prueba aparte.
  await db.query('UPDATE settings SET simulated_payments = false WHERE id = 1');
  // Sin colchón por contratiempos, salvo en la prueba que lo verifica.
  await db.query('UPDATE settings SET buffer_pct = 0, buffer_min = 0 WHERE id = 1');

  // Miércoles 2 de diciembre de 2026, 12:00 hora argentina.
  setNow('2026-12-02T15:00:00Z');

  const cfg = loadConfig({ databaseUrl: 'x', maps: { provider: 'demo' }, appEnv: 'demo', publicUrl: 'http://localhost', sessionSecret: 'test-secret', driverPassword: 'demo1234', ...cfgOverrides });
  cfg.demo = { maps: true, payments: !payments, messaging: !messenger, any: true };
  const push = pushSend ? createPush(db, cfg, { sendImpl: pushSend }) : undefined;
  const app = createApp({ db, cfg, mpFactory: payments, mpFetch, messenger, maps, push });
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;

  async function call(method, p, body, headers = {}) {
    const res = await fetch(url + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, headers: res.headers };
  }

  async function stop() {
    setNow(null);
    await new Promise((r) => server.close(r));
    await db.end();
    await pg.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }

  /** Cotiza y crea una reserva retenida. */
  async function hold({ originId = 'demo-1', destinationId = 'demo-2', date = '2026-12-03', time = '10:00', name = 'Rosa Pérez', phone = '11 2345 6789' } = {}) {
    const q = await call('POST', '/api/quote', { originId, destinationId, date, time });
    if (q.status !== 200) throw new Error(`quote ${q.status} ${JSON.stringify(q.data)}`);
    const b = await call('POST', '/api/bookings', { quoteId: q.data.quote.id, date, time, name, phone, passengers: 2 });
    return { quote: q.data, booking: b };
  }

  return { db, cfg, app, url, call, stop, hold, pg, pgUrl: (name) => `postgres://test:test@localhost:${port}/${name}` };
}

export const checkoutIdOf = (booking) => booking.data.checkoutUrl.split('/').pop();
