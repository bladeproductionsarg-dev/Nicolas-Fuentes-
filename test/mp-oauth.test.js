// "Conectar Mercado Pago": el cliente autoriza su cuenta y los cobros salen con SU token.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.js';
import { createMercadoPago } from '../src/payments/mercadopago.js';

const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const tokenRequests = [];
const prefAuth = [];
let env;
let cookie;

// Servidor OAuth simulado de Mercado Pago.
function mpFetch(url, opts = {}) {
  const u = new URL(url);
  if (u.pathname === '/oauth/token') {
    const body = JSON.parse(opts.body);
    tokenRequests.push(body);
    if (body.code === 'malo') return json(400, { message: 'invalid_grant' });
    return json(200, { access_token: 'TOKEN-DEL-CLIENTE', refresh_token: 'REFRESH-1', expires_in: 15552000, user_id: 777, live_mode: true });
  }
  if (u.pathname === '/users/me') return json(200, { nickname: 'VIAJESNICO' });
  return json(404, {});
}

// API de pagos simulada: registra con qué token se crean las preferencias.
function apiFetch(url, opts = {}) {
  const u = new URL(url);
  if (u.pathname === '/checkout/preferences') {
    prefAuth.push(opts.headers.Authorization);
    return json(201, { id: `pref-${prefAuth.length}`, init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=x' });
  }
  return json(404, {});
}

const get = (path) => fetch(env.url + path, { headers: { cookie }, redirect: 'manual' });

before(async () => {
  env = await startEnv({
    cfgOverrides: { mercadopago: { provider: 'mercadopago', accessToken: '', clientId: '8775715628997243', clientSecret: 'secreto-de-la-app', webhookSecret: '' } },
    payments: (cfg, opts) => createMercadoPago(cfg, { ...opts, fetchImpl: apiFetch }),
    mpFetch,
  });
  const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(async () => { await env.stop(); });

test('sin cuenta conectada, la página sigue en modo demostración', async () => {
  const st = await env.call('GET', '/api/chofer/mercadopago', undefined, { cookie });
  assert.deepEqual([st.data.oauthEnabled, st.data.connected], [true, false]);
  const cfg = await env.call('GET', '/api/config');
  assert.equal(cfg.data.demo.payments, true);
  const { booking } = await env.hold({ date: '2026-12-03', time: '09:00' });
  assert.match(booking.data.checkoutUrl, /^\/demo\/pago\//);
});

test('el botón lleva a Mercado Pago con un state de un solo uso', async () => {
  assert.equal((await fetch(`${env.url}/api/chofer/mercadopago/conectar`, { redirect: 'manual' })).status, 401);
  const r = await get('/api/chofer/mercadopago/conectar');
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://auth.mercadopago.com.ar/authorization');
  assert.equal(loc.searchParams.get('client_id'), '8775715628997243');
  assert.equal(loc.searchParams.get('redirect_uri'), 'http://localhost/api/mercadopago/callback');
  const state = loc.searchParams.get('state');

  // Un state inventado no conecta nada.
  const bad = await fetch(`${env.url}/api/mercadopago/callback?code=abc&state=inventado`, { redirect: 'manual' });
  assert.match(bad.headers.get('location'), /mp=error/);

  const ok = await fetch(`${env.url}/api/mercadopago/callback?code=abc&state=${state}`, { redirect: 'manual' });
  assert.equal(ok.headers.get('location'), '/chofer?ver=ajustes&mp=conectado');
  assert.equal(tokenRequests.at(-1).grant_type, 'authorization_code');
  assert.equal(tokenRequests.at(-1).redirect_uri, 'http://localhost/api/mercadopago/callback');

  // El mismo state no sirve dos veces.
  const again = await fetch(`${env.url}/api/mercadopago/callback?code=abc&state=${state}`, { redirect: 'manual' });
  assert.match(again.headers.get('location'), /mp=error/);

  const st = await env.call('GET', '/api/chofer/mercadopago', undefined, { cookie });
  assert.deepEqual([st.data.connected, st.data.nickname], [true, 'VIAJESNICO']);
});

test('los tokens se guardan cifrados y los cobros se crean con el token del cliente', async () => {
  const { rows: [s] } = await env.db.query('SELECT mp_access_token, mp_refresh_token, mp_user_id FROM settings');
  assert.ok(!s.mp_access_token.includes('TOKEN-DEL-CLIENTE'));
  assert.ok(!s.mp_refresh_token.includes('REFRESH-1'));
  assert.equal(s.mp_user_id, '777');
  const cfg = await env.call('GET', '/api/config');
  assert.equal(cfg.data.demo.payments, false);
  const { booking } = await env.hold({ date: '2026-12-03', time: '14:00' });
  assert.match(booking.data.checkoutUrl, /^https:\/\/www\.mercadopago\.com\.ar\//);
  assert.equal(prefAuth.at(-1), 'Bearer TOKEN-DEL-CLIENTE');
});

test('al desconectar vuelve al modo demostración', async () => {
  const r = await env.call('POST', '/api/chofer/mercadopago/desconectar', {}, { cookie });
  assert.equal(r.data.connected, false);
  const { booking } = await env.hold({ date: '2026-12-04', time: '09:00' });
  assert.match(booking.data.checkoutUrl, /^\/demo\/pago\//);
});
