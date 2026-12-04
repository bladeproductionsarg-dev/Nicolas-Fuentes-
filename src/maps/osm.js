// Proveedor de mapas GRATUITO, sin claves:
// - Georef (Gobierno de Argentina) para direcciones con altura: devuelve solo alturas que existen
//   en esa calle, con su localidad, y las ubica en el mapa.
// - Photon (OpenStreetMap) para lugares sin número: hospitales, aeropuertos, terminales…
// - OSRM (OpenStreetMap) para la distancia y la duración en auto por calles.
// Los identificadores que se mandan al navegador van firmados, para que nadie pueda cambiar
// las coordenadas y abaratar un viaje.
import crypto from 'node:crypto';
import { createTollDetector, crossingDirection } from '../tolls.js';

// Nombres de vías rápidas (para rotular "Por autopista").
const MOTORWAY = /^(Acceso |Autopista|Au\.? |Avenida General Paz|Camino (Parque )?del Buen Ayre|Ruta Nacional|Ramal )/i;

const GEOREF = 'https://apis.datos.gob.ar/georef/api/v2.0/direcciones';
const PHOTON = 'https://photon.komoot.io/api/';
const OSRM = 'https://router.project-osrm.org/route/v1/driving';
const UA = 'reservas-viajes/1.0 (https://github.com/bladeproductionsarg-dev/Nicolas-Fuentes-)';

/** Calle más cercana a una cabina (para nombrar la plaza de peaje). */
function nearestStreet(steps, b) {
  let best = null;
  let bestD = Infinity;
  for (const st of steps) {
    const [lng, lat] = st.maneuver?.location || [];
    if (!st.name || lat === undefined) continue;
    const d = (lat - b.lat) ** 2 + (lng - b.lng) ** 2;
    if (d < bestD) { bestD = d; best = st.name; }
  }
  return best;
}

const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s(/-])([a-záéíóúñü])/g, (m, a, b) => a + b.toUpperCase());

/** Memoria corta: la misma búsqueda o el mismo recorrido no se vuelven a pedir afuera. */
function memo(limit, ttlMs) {
  const m = new Map();
  return {
    get(k) {
      const e = m.get(k);
      if (!e) return undefined;
      if (Date.now() > e.t) { m.delete(k); return undefined; }
      return e.v;
    },
    set(k, v) {
      if (m.size >= limit) m.delete(m.keys().next().value);
      m.set(k, { v, t: Date.now() + ttlMs });
    },
  };
}

export function createOsmMaps({ secret, provinces = ['02', '06'], center = { lat: -34.61, lng: -58.44 }, fetchImpl = fetch, tollDetector = createTollDetector({ fetchImpl }) }) {
  const placesCache = memo(500, 30 * 60 * 1000);
  const routeCache = memo(300, 30 * 60 * 1000);
  const routesCache = memo(200, 30 * 60 * 1000);
  const sign = (payload) => crypto.createHmac('sha256', `places:${secret}`).update(payload).digest('base64url').slice(0, 22);

  function makeId(place) {
    const payload = Buffer.from(JSON.stringify({ l: place.label, a: +place.lat.toFixed(6), o: +place.lng.toFixed(6), p: place.precise ? 1 : 0 })).toString('base64url');
    return `p.${payload}.${sign(payload)}`;
  }
  function readId(id) {
    const [kind, payload, sig] = String(id || '').split('.');
    if (kind !== 'p' || !payload || !sig) return null;
    const expected = sign(payload);
    if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
    try {
      const d = JSON.parse(Buffer.from(payload, 'base64url').toString());
      return { label: d.l, lat: d.a, lng: d.o, precise: d.p === 1 };
    } catch {
      return null;
    }
  }

  async function getJson(url, timeoutMs = 8000) {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function georef(query) {
    // "San Martín 100, Morón" → dirección + localidad
    const [street, ...rest] = query.split(',');
    if (!/\d/.test(street)) return [];
    const localidad = rest.join(' ').trim();
    const lists = await Promise.all(provinces.map((prov) => {
      const q = new URLSearchParams({ direccion: street.trim(), provincia: prov, max: '30', aplanar: 'true', campos: 'completo' });
      if (localidad.length >= 3) q.set('localidad', localidad);
      return getJson(`${GEOREF}?${q}`, 4000).then((d) => d.direcciones || []).catch(() => []);
    }));
    const flat = (d) => ({
      lat: d.ubicacion_lat ?? d.ubicacion?.lat,
      lon: d.ubicacion_lon ?? d.ubicacion?.lon,
      calle_nombre: d.calle_nombre ?? d.calle?.nombre,
      altura_valor: d.altura_valor ?? d.altura?.valor,
      localidad_nombre: d.localidad_nombre ?? d.localidad?.nombre,
      localidad_censal_nombre: d.localidad_censal_nombre ?? d.localidad_censal?.nombre,
      departamento_nombre: d.departamento_nombre ?? d.departamento?.nombre,
      provincia_id: d.provincia_id ?? d.provincia?.id,
    });
    return lists.flat().map(flat)
      // Sin coordenadas = esa altura no existe en esa calle de esa localidad: se descarta.
      .filter((d) => Number.isFinite(d.lat) && Number.isFinite(d.lon) && d.calle_nombre && d.altura_valor)
      .map((d) => {
        const calle = titleCase(d.calle_nombre).replace(/^Av /, 'Av. ').replace(/^Pje /, 'Pje. ');
        const altura = d.altura_valor;
        const loc = d.localidad_nombre || d.localidad_censal_nombre || d.departamento_nombre;
        const zona = d.provincia_id === '02' ? `${titleCase(loc)}, CABA` : [titleCase(loc), d.departamento_nombre && d.departamento_nombre !== loc ? titleCase(d.departamento_nombre) : null, 'Buenos Aires'].filter(Boolean).join(', ');
        return { main: `${calle} ${altura}`, secondary: zona, lat: d.lat, lng: d.lon, precise: true, score: matchScore(street, d.calle_nombre) };
      })
      .filter((x, _, all) => x.score >= Math.max(...all.map((y) => y.score)) - 0.001)
      // Primero las que coinciden con lo escrito y, entre ellas, las más cercanas a la zona de servicio.
      .sort((x, y) => dist2(x) - dist2(y));
  }
  const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const STOP = new Set(['av', 'avenida', 'calle', 'de', 'del', 'la', 'las', 'los', 'el', 'pje', 'pasaje', 'gral', 'general', 'dr', 'ing', 'grl']);
  /** Qué parte de las palabras escritas aparecen enteras en el nombre de la calle (0 a 1). */
  function matchScore(typed, calle) {
    const words = norm(typed).replace(/[\d.,]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
    if (!words.length) return 1;
    const have = new Set(norm(calle).replace(/[.,]/g, ' ').split(/\s+/));
    return words.filter((w) => have.has(w)).length / words.length;
  }
  const dist2 = (p) => (p.lat - center.lat) ** 2 + ((p.lng - center.lng) * Math.cos((center.lat * Math.PI) / 180)) ** 2;
  const shortArea = (txt) => String(txt || '').replace(/Ciudad Autónoma de Buenos Aires/gi, 'CABA');

  async function photon(query) {
    const q = new URLSearchParams({ q: query, limit: '8', lat: String(center.lat), lon: String(center.lng), bbox: '-73.6,-55.1,-53.6,-21.7' });
    const data = await getJson(`${PHOTON}?${q}`, 4000).catch(() => ({ features: [] }));
    return (data.features || [])
      .filter((f) => f.properties?.countrycode === 'AR' && f.geometry?.coordinates)
      .map((f) => {
        const p = f.properties;
        const [lng, lat] = f.geometry.coordinates;
        const isStreet = p.osm_key === 'highway' || ['street', 'city', 'district', 'locality', 'county', 'state', 'country', 'postcode'].includes(p.type);
        const streetLine = p.street ? `${p.street}${p.housenumber ? ` ${p.housenumber}` : ''}` : null;
        const town = p.city || p.district || p.locality || p.county;
        const main = p.housenumber && !p.name ? streetLine : p.name || streetLine;
        const parts = [p.name && streetLine ? streetLine : null, town, p.state].filter(Boolean).map(shortArea);
        const secondary = parts.filter((x, i) => parts.indexOf(x) === i).join(', ');
        return { main, secondary, lat, lng, precise: Boolean(p.housenumber) || !isStreet };
      })
      .filter((x) => x.main);
  }

  return {
    name: 'osm',
    async autocomplete(query) {
      const q = query.trim().replace(/\s+/g, ' ');
      const key = q.toLowerCase();
      const hit = placesCache.get(key);
      if (hit) return hit;
      const [a, b] = await Promise.all([georef(q), /\d/.test(q.split(',')[0]) ? Promise.resolve([]) : photon(q)]);
      const seen = new Set();
      const out = [];
      const kept = [];
      for (const x of [...a, ...b]) {
        const key = `${x.main}|${x.secondary}`.toLowerCase();
        if (seen.has(key)) continue;
        // Mismo lugar con varias entradas (por ejemplo, las puertas de un hospital): se muestra una sola.
        if (kept.some((k) => k.main === x.main && Math.abs(k.lat - x.lat) < 0.004 && Math.abs(k.lng - x.lng) < 0.004)) continue;
        seen.add(key);
        kept.push(x);
        out.push({ id: makeId({ label: `${x.main}, ${x.secondary}`, lat: x.lat, lng: x.lng, precise: x.precise }), main: x.main, secondary: x.secondary });
        if (out.length === 6) break;
      }
      if (out.length) placesCache.set(key, out);
      return out;
    },
    async resolve(id) {
      const p = readId(id);
      if (!p) return { ok: false, code: 'not_found' };
      if (!p.precise) return { ok: false, code: 'not_precise' };
      return { ok: true, place: { id, label: p.label, lat: p.lat, lng: p.lng } };
    },
    /**
     * Caminos posibles (hasta 3) con sus peajes: [{ ok, distanceMeters, durationSeconds, path, booths,
     * tollsUnknown, motorway, mainRoad }].
     */
    async routes(origin, dest) {
      async function buildRoute(r) {
        const coords = (r.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]);
        const nodes = r.legs.flatMap((l) => l.annotation?.nodes || []);
        const steps = r.legs.flatMap((l) => l.steps || []);
        const motorway = steps.some((st) => st.distance > 800 && MOTORWAY.test(st.name || ''));
        let booths = [];
        let tollsUnknown = false;
        try {
          booths = await tollDetector.boothsOn(nodes);
        } catch {
          tollsUnknown = motorway; // no se pudo consultar OpenStreetMap: si va por autopista, el peaje queda a confirmar
        }
        booths = booths.map((b) => ({ ...b, direction: crossingDirection(coords, b), street: nearestStreet(steps, b) }));
        const named = steps.filter((st) => st.name).sort((x, y) => y.distance - x.distance);
        const motorwayName = steps.filter((st) => MOTORWAY.test(st.name || '')).sort((x, y) => y.distance - x.distance)[0]?.name || null;
        const step = Math.max(1, Math.ceil(coords.length / 300));
        return {
          ok: true,
          distanceMeters: Math.round(r.distance),
          durationSeconds: Math.round(r.duration),
          path: coords.filter((_, i) => i % step === 0 || i === coords.length - 1).map(([lat, lng]) => [+lat.toFixed(5), +lng.toFixed(5)]),
          geometry: coords, // recorrido completo, para comprobar si pasa por tramos marcados
          booths,
          tollsUnknown,
          motorway: motorway || booths.length > 0,
          motorwayName,
          mainRoad: named[0]?.name || null,
        };
      }
      /** Camino sin peaje pasando por un punto a un costado de la línea recta (se prueban varios). */
      async function tollFreeDetour(o, d) {
        const k = Math.cos((o.lat * Math.PI) / 180);
        const dx = (d.lng - o.lng) * k;
        const dy = d.lat - o.lat;
        const len = Math.hypot(dx, dy) || 1;
        const mid = { lat: (o.lat + d.lat) / 2, lng: (o.lng + d.lng) / 2 };
        const tries = [0.012, -0.012, 0.025, -0.025].map((off) => ({ lat: mid.lat + (dx / len) * off, lng: mid.lng - ((dy / len) * off) / k }));
        const found = await Promise.all(tries.map(async (w) => {
          try {
            const data = await getJson(`${OSRM}/${o.lng},${o.lat};${w.lng},${w.lat};${d.lng},${d.lat}?steps=true&overview=full&geometries=geojson&annotations=nodes&continue_straight=true`);
            if (data.code !== 'Ok' || !data.routes?.length) return null;
            const r = await buildRoute(data.routes[0]);
            return r.booths.length || r.tollsUnknown ? null : r;
          } catch {
            return null;
          }
        }));
        return found.filter(Boolean).sort((x, y) => x.durationSeconds - y.durationSeconds)[0] || null;
      }
      if (Math.abs(origin.lat - dest.lat) < 1e-4 && Math.abs(origin.lng - dest.lng) < 1e-4) return [{ ok: false, code: 'same_place' }];
      const rkey = `${origin.lat.toFixed(5)},${origin.lng.toFixed(5)};${dest.lat.toFixed(5)},${dest.lng.toFixed(5)}`;
      const cached = routesCache.get(rkey);
      if (cached) return cached;
      let data;
      try {
        data = await getJson(`${OSRM}/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?alternatives=2&steps=true&overview=full&geometries=geojson&annotations=nodes`);
      } catch {
        return [{ ok: false, code: 'no_route' }];
      }
      if (data.code !== 'Ok' || !data.routes?.length) return [{ ok: false, code: 'no_route' }];
      const out = [];
      for (const r of data.routes.slice(0, 3)) out.push(await buildRoute(r));
      // Si todos los caminos pasan por un peaje, se busca uno sin peaje forzando el paso por otra zona
      // (el servidor público de OSRM no permite pedir "sin peajes").
      if (out.every((r) => r.booths.length || r.tollsUnknown)) {
        const free = await tollFreeDetour(origin, dest);
        if (free) out.push(free);
      }
      routesCache.set(rkey, out);
      return out;
    },
    async route(origin, dest) {
      if (Math.abs(origin.lat - dest.lat) < 1e-4 && Math.abs(origin.lng - dest.lng) < 1e-4) return { ok: false, code: 'same_place' };
      const rkey = `${origin.lat.toFixed(5)},${origin.lng.toFixed(5)};${dest.lat.toFixed(5)},${dest.lng.toFixed(5)}`;
      const cached = routeCache.get(rkey);
      if (cached) return cached;
      let data;
      try {
        data = await getJson(`${OSRM}/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=simplified&geometries=geojson&alternatives=false`);
      } catch {
        return { ok: false, code: 'no_route' };
      }
      const r = data.routes?.[0];
      if (data.code !== 'Ok' || !r) return { ok: false, code: 'no_route' };
      const coords = r.geometry?.coordinates || [];
      const step = Math.max(1, Math.ceil(coords.length / 300));
      const path = coords.filter((_, i) => i % step === 0 || i === coords.length - 1).map(([lng, lat]) => [+lat.toFixed(5), +lng.toFixed(5)]);
      const result = { ok: true, distanceMeters: Math.round(r.distance), durationSeconds: Math.round(r.duration), path };
      routeCache.set(rkey, result);
      return result;
    },
  };
}
