import test from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.js';

test('pago simulado: el interruptor del panel cambia Mercado Pago por la pantalla de prueba', async () => {
  const env = await startEnv({
    cfgOverrides: { mercadopago: { provider: 'mercadopago', accessToken: 'TEST-123' } },
    payments: () => ({
      name: 'mercadopago',
      async createCheckout() { return { id: `pref-${Date.now()}`, redirectUrl: 'https://www.mercadopago.com.ar/checkout' }; },
      verifyWebhook: () => ({ ok: true }),
      async getPayment() { return null; },
      async searchByReference() { return []; },
    }),
  });
  try {
    const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    assert.equal((await env.call('GET', '/api/config')).data.demo.payments, false);
    const real = await env.hold({ date: '2026-12-03', time: '09:00' });
    assert.match(real.booking.data.checkoutUrl, /mercadopago/);

    assert.equal((await env.call('POST', '/api/chofer/pagos-simulados', { on: true })).status, 401);
    const on = await env.call('POST', '/api/chofer/pagos-simulados', { on: true }, { cookie });
    assert.equal(on.data.simulated, true);
    assert.equal((await env.call('GET', '/api/config')).data.demo.payments, true);
    const sim = await env.hold({ date: '2026-12-03', time: '12:00' });
    assert.doesNotMatch(sim.booking.data.checkoutUrl, /mercadopago\.com/);

    const off = await env.call('POST', '/api/chofer/pagos-simulados', { on: false }, { cookie });
    assert.equal(off.data.simulated, false);
  } finally {
    await env.stop();
  }
});
