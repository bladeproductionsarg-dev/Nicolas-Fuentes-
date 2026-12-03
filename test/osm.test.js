// Proveedor gratuito de direcciones (Georef + Photon + OSRM) con respuestas simuladas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOsmMaps } from '../src/maps/osm.js';

const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const calls = [];

function fakeFetch(url) {
  const u = new URL(url);
  calls.push(u);
  if (u.host === 'apis.datos.gob.ar') {
    const prov = u.searchParams.get('provincia');
    if (prov === '02') {
      return json({ direcciones: [
        // Esa altura no existe en Balvanera: Georef no la ubica → se descarta.
        { calle_nombre: 'AV CORRIENTES', altura_valor: 1234, localidad_censal_nombre: 'Balvanera', provincia_id: '02', ubicacion_lat: null, ubicacion_lon: null },
        { calle_nombre: 'AV CORRIENTES', altura_valor: 1234, localidad_censal_nombre: 'San Nicolás', departamento_nombre: 'Comuna 1', provincia_id: '02', ubicacion_lat: -34.6038563, ubicacion_lon: -58.3841901 },
        // Coincidencia parcial de Georef (otra calle): se descarta si hay una exacta.
        { calle_nombre: 'CORREA', altura_valor: 1234, localidad_censal_nombre: 'Núñez', provincia_id: '02', ubicacion_lat: -34.55, ubicacion_lon: -58.46 },
      ] });
    }
    return json({ direcciones: [] });
  }
  if (u.host === 'photon.komoot.io') {
    return json({ features: [
      { geometry: { coordinates: [-58.4164, -34.558] }, properties: { countrycode: 'AR', osm_key: 'aeroway', name: 'Aeroparque Jorge Newbery', city: 'Buenos Aires', type: 'house' } },
      { geometry: { coordinates: [-58.42, -34.6] }, properties: { countrycode: 'AR', osm_key: 'highway', name: 'Avenida Rivadavia', city: 'Buenos Aires', type: 'street' } },
      { geometry: { coordinates: [-70, -33] }, properties: { countrycode: 'CL', name: 'Santiago' } },
    ] });
  }
  if (u.host === 'router.project-osrm.org') {
    return json({ code: 'Ok', routes: [{ distance: 12345.6, duration: 1500.2, geometry: { coordinates: [[-58.38, -34.6], [-58.40, -34.58], [-58.41, -34.56]] } }] });
  }
  return json({}, 404);
}

const maps = createOsmMaps({ secret: 'secreto', fetchImpl: fakeFetch });

test('direcciones con altura: solo las que existen, con su localidad', async () => {
  const s = await maps.autocomplete('av corrientes 1234');
  assert.equal(s.length, 1);
  assert.equal(s[0].main, 'Av. Corrientes 1234');
  assert.match(s[0].secondary, /San Nicolás, CABA/);
  const georefCalls = calls.filter((u) => u.host === 'apis.datos.gob.ar');
  assert.deepEqual(georefCalls.map((u) => u.searchParams.get('provincia')).sort(), ['02', '06']);
  const r = await maps.resolve(s[0].id);
  assert.equal(r.ok, true);
  assert.equal(r.place.lat, -34.603856);
});

test('lugares sin número (Photon): el lugar sí, una calle sola no', async () => {
  const s = await maps.autocomplete('aeroparque');
  assert.deepEqual(s.map((x) => x.main), ['Aeroparque Jorge Newbery', 'Avenida Rivadavia']);
  assert.equal((await maps.resolve(s[0].id)).ok, true);
  assert.deepEqual(await maps.resolve(s[1].id), { ok: false, code: 'not_precise' });
});

test('un id adulterado (otras coordenadas) no se acepta', async () => {
  const [s] = await maps.autocomplete('av corrientes 1234');
  const [, payload, sig] = s.id.split('.');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
  data.a = -34.9;
  const forged = `p.${Buffer.from(JSON.stringify(data)).toString('base64url')}.${sig}`;
  assert.deepEqual(await maps.resolve(forged), { ok: false, code: 'not_found' });
});

test('ruta por calles con distancia, duración y trazado', async () => {
  const r = await maps.route({ lat: -34.6, lng: -58.38 }, { lat: -34.56, lng: -58.41 });
  assert.equal(r.ok, true);
  assert.equal(r.distanceMeters, 12346);
  assert.equal(r.durationSeconds, 1500);
  assert.deepEqual(r.path[0], [-34.6, -58.38]);
  assert.deepEqual(await maps.route({ lat: 1, lng: 1 }, { lat: 1, lng: 1 }), { ok: false, code: 'same_place' });
});
