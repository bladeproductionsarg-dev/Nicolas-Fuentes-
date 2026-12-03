// Proveedor de mapas de DEMOSTRACIÓN: un listado fijo de direcciones y distancias aproximadas.
// Sirve para mostrar el recorrido completo sin una clave de Google Maps. No usar en producción.

const PLACES = [
  ['Av. Corrientes 1234', 'San Nicolás, Ciudad de Buenos Aires', -34.6037, -58.3846],
  ['Av. Santa Fe 3200', 'Palermo, Ciudad de Buenos Aires', -34.5875, -58.4106],
  ['Av. Cabildo 2000', 'Belgrano, Ciudad de Buenos Aires', -34.5597, -58.46],
  ['Av. Rivadavia 6000', 'Caballito, Ciudad de Buenos Aires', -34.626, -58.44],
  ['Av. Pueyrredón 1640', 'Recoleta, Ciudad de Buenos Aires (Hospital Alemán)', -34.5917, -58.4019],
  ['Tte. Gral. Juan D. Perón 4190', 'Almagro, Ciudad de Buenos Aires (Hospital Italiano)', -34.6066, -58.4249],
  ['Av. Antártida Argentina 1100', 'Retiro, Ciudad de Buenos Aires (Terminal de Ómnibus)', -34.5915, -58.3746],
  ['Av. Costanera Rafael Obligado s/n', 'Palermo, Ciudad de Buenos Aires (Aeroparque)', -34.558, -58.4164],
  ['Autopista Ricchieri Km 33,5', 'Ezeiza, Buenos Aires (Aeropuerto Internacional)', -34.8222, -58.5358],
  ['San Martín 100', 'Quilmes, Buenos Aires', -34.7206, -58.2546],
  ['San Martín 100', 'Morón, Buenos Aires', -34.6534, -58.6198],
  ['San Martín 100', 'San Isidro, Buenos Aires', -34.4717, -58.5126],
  ['San Martín 100', 'Lomas de Zamora, Buenos Aires', -34.7609, -58.4062],
  ['Av. Maipú 1500', 'Vicente López, Buenos Aires', -34.526, -58.476],
  ['Av. del Libertador 15000', 'Acassuso, Buenos Aires', -34.479, -58.505],
  ['Av. Mitre 500', 'Avellaneda, Buenos Aires', -34.6627, -58.3653],
  ['Belgrano 300', 'Tigre, Buenos Aires', -34.426, -58.5797],
  ['Av. Tratado del Pilar 300', 'Pilar, Buenos Aires', -34.4587, -58.914],
  ['San Martín 200', 'Luján, Buenos Aires', -34.5703, -59.105],
  ['Calle 7 800', 'La Plata, Buenos Aires', -34.918, -57.95],
  ['Av. Pedro Luro 2500', 'Mar del Plata, Buenos Aires', -38.0023, -57.5575],
].map(([main, secondary, lat, lng], i) => ({ id: `demo-${i + 1}`, main, secondary, lat, lng, precise: true }));

// Una calle sin altura, para mostrar cómo se pide corregir una dirección imprecisa.
PLACES.push({ id: 'demo-sin-altura', main: 'Av. Corrientes', secondary: 'Ciudad de Buenos Aires (sin número)', lat: -34.6037, lng: -58.3846, precise: false });

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function haversineKm(a, b) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function createDemoMaps() {
  return {
    name: 'demo',
    async autocomplete(query) {
      const terms = norm(query).split(/[\s,]+/).filter(Boolean);
      if (!terms.length) return [];
      return PLACES
        .filter((p) => {
          const hay = norm(`${p.main} ${p.secondary}`);
          return terms.every((t) => hay.includes(t));
        })
        .slice(0, 6)
        .map(({ id, main, secondary }) => ({ id, main, secondary }));
    },
    async resolve(id) {
      const p = PLACES.find((x) => x.id === id);
      if (!p) return { ok: false, code: 'not_found' };
      if (!p.precise) return { ok: false, code: 'not_precise' };
      return { ok: true, place: { id: p.id, label: `${p.main}, ${p.secondary}`, lat: p.lat, lng: p.lng } };
    },
    async route(origin, dest) {
      const straight = haversineKm(origin, dest);
      if (straight < 0.05) return { ok: false, code: 'same_place' };
      const km = straight * (straight < 30 ? 1.35 : 1.15);
      const speed = km < 15 ? 25 : km < 60 ? 45 : 85; // km/h promedio estimado
      return { ok: true, distanceMeters: Math.round(km * 1000), durationSeconds: Math.round((km / speed) * 3600) + 5 * 60, path: [[origin.lat, origin.lng], [dest.lat, dest.lng]] };
    },
  };
}
