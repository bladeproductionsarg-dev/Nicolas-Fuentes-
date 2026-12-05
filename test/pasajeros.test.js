import test from 'node:test';
import assert from 'node:assert/strict';
import { startEnv } from './helpers.js';
import { parsePlaylist, playlistService } from '../src/extras.js';

test('playlist: acepta links de servicios de música (también lo que copia "Compartir") y rechaza otros', () => {
  assert.equal(parsePlaylist(''), null);
  assert.equal(parsePlaylist('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc'), 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc');
  assert.equal(parsePlaylist('open.spotify.com/playlist/37i9'), 'https://open.spotify.com/playlist/37i9');
  assert.equal(parsePlaylist('Escuchá Viaje en Spotify https://spotify.link/AbC123'), 'https://spotify.link/AbC123');
  assert.equal(playlistService('https://music.youtube.com/playlist?list=PL1'), 'YouTube Music');
  assert.equal(playlistService('https://www.youtube.com/playlist?list=PL1'), 'YouTube');
  assert.equal(playlistService('https://music.apple.com/ar/playlist/x/pl.1'), 'Apple Music');
  assert.throws(() => parsePlaylist('https://ejemplo.com/musica'), /Spotify/);
  assert.throws(() => parsePlaylist('javascript:alert(1)'), /Spotify/);
  assert.throws(() => parsePlaylist('https://open.spotify.com.malo.com/x'), /Spotify/);
});

test('reserva: la cantidad de pasajeros es obligatoria, respeta el máximo y el chofer ve pasajeros y playlist', async () => {
  const env = await startEnv({
    payments: () => ({
      name: 'mercadopago',
      async createCheckout() { return { id: `pref-${Date.now()}`, redirectUrl: 'https://www.mercadopago.com.ar/checkout' }; },
      verifyWebhook: () => ({ ok: true }),
      async getPayment() { return null; },
      async searchByReference() { return []; },
    }),
  });
  try {
    assert.equal((await env.call('GET', '/api/config')).data.maxPassengers, 4);
    const date = '2026-12-03';
    const q = await env.call('POST', '/api/quote', { originId: 'demo-1', destinationId: 'demo-2', date, time: '10:00' });
    const base = { quoteId: q.data.quote.id, date, time: '10:00', name: 'Rosa', phone: '11 2345 6789' };

    const sin = await env.call('POST', '/api/bookings', base);
    assert.equal(sin.status, 400);
    assert.equal(sin.data.field, 'passengers');
    const muchos = await env.call('POST', '/api/bookings', { ...base, passengers: 5 });
    assert.equal(muchos.status, 400);
    assert.match(muchos.data.message, /hasta 4/);
    const malLink = await env.call('POST', '/api/bookings', { ...base, passengers: 3, playlist: 'https://ejemplo.com/x' });
    assert.equal(malLink.data.field, 'playlist');

    const ok = await env.call('POST', '/api/bookings', { ...base, passengers: 3, playlist: 'open.spotify.com/playlist/abc' });
    assert.equal(ok.status, 201);
    const pub = await env.call('GET', `/api/bookings/${ok.data.code}?t=${ok.data.token}`);
    assert.equal(pub.data.passengers, 3);
    assert.equal(pub.data.playlistService, 'Spotify');

    const login = await env.call('POST', '/api/chofer/login', { password: 'demo1234' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const agenda = await env.call('GET', `/api/chofer/agenda?date=${date}`, undefined, { cookie });
    const trip = agenda.data.trips.find((t) => t.code === ok.data.code);
    assert.equal(trip.passengers, 3);
    assert.equal(trip.playlistUrl, 'https://open.spotify.com/playlist/abc');

    // El chofer cambia el máximo (por ejemplo, si usa una camioneta).
    const aj = await env.call('PUT', '/api/chofer/ajustes', { maxPassengers: 6 }, { cookie });
    assert.equal(aj.data.maxPassengers, 6);
  } finally {
    await env.stop();
  }
});
