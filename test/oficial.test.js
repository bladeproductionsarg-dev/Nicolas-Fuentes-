import test from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.js';
import { loadConfig, validateConfig } from '../src/config.js';

test('modo oficial: arranca sin WhatsApp, sin cartel de demostración, sin peaje de prueba ni pago simulado', async () => {
  const cfg = loadConfig({
    appEnv: 'production', databaseUrl: 'x', publicUrl: 'https://reservas.example',
    sessionSecret: 'x'.repeat(40), driverPassword: 'clave-larga-123',
    maps: { provider: 'osm' }, mercadopago: { provider: 'mercadopago', clientId: '1', clientSecret: 's', accessToken: '' },
  });
  assert.deepEqual(validateConfig(cfg), []);

  const env = await startEnv({ cfgOverrides: { appEnv: 'production', driverPassword: 'clave-larga-123' } });
  try {
    const conf = (await env.call('GET', '/api/config')).data;
    assert.equal(conf.demo.any, false);
    assert.equal(conf.whatsapp, false);

    const login = await env.call('POST', '/api/chofer/login', { password: 'clave-larga-123' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const peajes = (await env.call('GET', '/api/chofer/peajes', undefined, { cookie })).data;
    assert.ok(!peajes.plazas.some((p) => p.source === 'prueba'));
    assert.equal((await env.call('POST', '/api/chofer/pagos-simulados', { on: true }, { cookie })).status, 400);
    const ajustes = (await env.call('GET', '/api/chofer/ajustes', undefined, { cookie })).data;
    assert.equal(ajustes.integrations.messaging, 'none');
    assert.equal(ajustes.mercadopago.canSimulate, false);
  } finally {
    await env.stop();
  }
});
