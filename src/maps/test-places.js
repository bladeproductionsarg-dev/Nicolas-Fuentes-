// Lugares de PRUEBA en Ituzaingó con tiempos de manejo fijos, para demostrar el cálculo de turnos.
// Aparecen en el buscador de direcciones al escribir "prueba" (solo fuera de producción).
// Entre dos lugares de prueba se usan los minutos de la tabla; con cualquier otra dirección,
// el proveedor de mapas real.

const P = (key, name, lat, lng) => ({ key, id: `prueba-${key}`, main: `Prueba · ${name}`, secondary: 'Ituzaingó · tiempos de prueba', lat, lng });

export const TEST_PLACES = [
  P('base', 'Base de Nicolás', -34.648, -58.679),
  P('ana', 'Casa de Ana', -34.642, -58.683),
  P('muni', 'Municipalidad de Ituzaingó', -34.6588, -58.6671),
  P('cerca', 'Pasajero cercano', -34.665, -58.66),
  P('lejos', 'Pasajero lejano', -34.69, -58.63),
  P('estacion', 'Estación Ituzaingó', -34.6563, -58.6735),
  P('hospital', 'Hospital de Ituzaingó', -34.671, -58.681),
  P('club', 'Club Ituzaingó', -34.652, -58.655),
  P('udaondo', 'Plaza Villa Udaondo', -34.63, -58.69),
  P('ramos', 'Ramos Mejía (estación)', -34.642, -58.565),
  P('centro', 'Ituzaingó Centro', -34.6585, -58.6625),
];

/** Minutos en auto entre lugares de prueba (valen en los dos sentidos). El resto de los pares: 15 min. */
export const TEST_MINUTES = {
  'ana|muni': 10, // viaje de las 8:00 de los ejemplos (8:00 → 8:10)
  'muni|cerca': 10, // ejemplo 1: búsqueda cercana
  'muni|lejos': 25, // ejemplo 2: búsqueda lejana
  'cerca|hospital': 20, // ejemplo 3: viaje de 20 min…
  'hospital|estacion': 15, // …y 15 min hasta la reserva de las 9:00 → llegaría 9:10
  'cerca|club': 15, // ejemplo 4: viaje de 15 min…
  'club|estacion': 10, // …y 10 min hasta la reserva de las 9:00 → llega 9:00 justo
  'estacion|udaondo': 10, // viaje de las 9:00 de los ejemplos 3 y 4
  'ramos|centro': 27, // el camino más rápido (por autopista)
  'centro|muni': 5, // ejemplo de peajes: del destino a la reserva de las 9:15
};

/** Caminos de prueba con peaje: Ramos Mejía ↔ Ituzaingó, por autopista (con peaje) o por calles internas. */
const TEST_TOLL = { key: 'prueba-peaje-ao', lat: -34.6307, lng: -58.6525, name: 'Prueba · Peaje Acceso Oeste', operator: 'Ejemplo' };
export const TEST_ROUTES = {
  'ramos|centro': [
    { min: 27, km: 13.9, via: [TEST_TOLL], motorway: true, motorwayName: 'Acceso Oeste' },
    { min: 37, km: 11.9, via: [{ lat: -34.652, lng: -58.61 }, { lat: -34.65, lng: -58.59 }], motorway: false, mainRoad: 'calles internas de Haedo' },
    { min: 40, km: 12.6, via: [{ lat: -34.658, lng: -58.62 }, { lat: -34.655, lng: -58.59 }], motorway: false, mainRoad: 'Avenida Rivadavia' },
  ],
};
export const TEST_DEFAULT_MIN = 15;

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const byKey = new Map(TEST_PLACES.map((p) => [p.key, p]));

export function testPlaceAt(point) {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return null;
  return TEST_PLACES.find((p) => Math.abs(p.lat - point.lat) < 1e-6 && Math.abs(p.lng - point.lng) < 1e-6) || null;
}

export function testMinutes(a, b) {
  if (a === b) return 0;
  return TEST_MINUTES[`${a}|${b}`] ?? TEST_MINUTES[`${b}|${a}`] ?? TEST_DEFAULT_MIN;
}

function haversineKm(a, b) {
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Envuelve un proveedor de mapas y le suma los lugares de prueba. */
export function withTestPlaces(inner) {
  return {
    ...inner,
    name: inner.name,
    testPlaces: true,
    async autocomplete(query, session) {
      const q = norm(query);
      if (q.includes('prueba') || q.includes('ejemplo')) {
        const terms = q.replace(/prueba|ejemplo|[·,]/g, ' ').split(/\s+/).filter((t) => t.length > 1);
        return TEST_PLACES
          .filter((p) => terms.every((t) => norm(p.main).includes(t)))
          .map(({ id, main, secondary }) => ({ id, main, secondary }));
      }
      return inner.autocomplete(query, session);
    },
    async resolve(id, session) {
      const p = TEST_PLACES.find((x) => x.id === id);
      if (p) return { ok: true, place: { id: p.id, label: `${p.main}, Ituzaingó`, lat: p.lat, lng: p.lng } };
      return inner.resolve(id, session);
    },
    async routes(origin, dest) {
      const a = testPlaceAt(origin);
      const b = testPlaceAt(dest);
      const forward = a && b && TEST_ROUTES[`${a.key}|${b.key}`];
      const defs = forward || (a && b && TEST_ROUTES[`${b.key}|${a.key}`]);
      if (defs) {
        return defs.map((r) => {
          const via = forward ? r.via : [...r.via].reverse();
          const path = [[a.lat, a.lng], ...via.map((v) => [v.lat, v.lng]), [b.lat, b.lng]];
          const booths = r.via.filter((v) => v.key).map((v) => ({
            ...v,
            // Hacia el este (Capital) o hacia el oeste (Provincia).
            direction: b.lng > a.lng ? 'hacia_capital' : 'hacia_provincia',
          }));
          return { ok: true, distanceMeters: r.km * 1000, durationSeconds: r.min * 60, path, geometry: path, booths, tollsUnknown: false, motorway: r.motorway, motorwayName: r.motorwayName || null, mainRoad: r.mainRoad || r.motorwayName, test: true };
        });
      }
      const single = (r) => [{ ...r, geometry: r.path, booths: [] }];
      if (a && b) return single(await this.route(origin, dest));
      if (inner.routes) return inner.routes(origin, dest);
      return single(await inner.route(origin, dest));
    },
    async route(origin, dest) {
      const a = testPlaceAt(origin);
      const b = testPlaceAt(dest);
      if (a && b) {
        if (a.key === b.key) return { ok: false, code: 'same_place' };
        const km = haversineKm(a, b) * 1.35;
        return {
          ok: true,
          distanceMeters: Math.round(km * 1000),
          durationSeconds: testMinutes(a.key, b.key) * 60,
          path: [[a.lat, a.lng], [b.lat, b.lng]],
          test: true,
        };
      }
      return inner.route(origin, dest);
    },
  };
}

export const testPlace = (key) => byKey.get(key);
