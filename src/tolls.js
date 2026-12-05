// Peajes de cada camino.
//
// 1. El mapa (OSRM) devuelve los nodos de OpenStreetMap por los que pasa el recorrido.
// 2. Se consulta en OpenStreetMap cuáles son cabinas de peaje (barrier=toll_booth): así se sabe qué peajes
//    atraviesa de verdad cada camino, una vez por cruce.
// 3. Las cabinas se agrupan en plazas. OpenStreetMap no informa precios: Nicolas carga el importe de cada
//    plaza en su panel, por sentido y franja horaria si corresponde. Sin importe → "Peaje a confirmar".
import { localParts, timeToMinutes } from './time.js';

const OSM_API = 'https://api.openstreetmap.org/api/0.6/nodes.json';
const UA = 'reservas-viajes/1.0 (https://github.com/bladeproductionsarg-dev/Nicolas-Fuentes-)';
export const CABA_CENTER = { lat: -34.6037, lng: -58.3816 };

function meters(a, b) {
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** Detecta cabinas de peaje entre los nodos de OpenStreetMap de un recorrido (con memoria por nodo). */
export function createTollDetector({ fetchImpl = fetch } = {}) {
  const known = new Map(); // id → null (no es peaje) | { lat, lng, tags }
  async function lookup(ids) {
    const missing = [...new Set(ids)].filter((id) => !known.has(id));
    for (let i = 0; i < missing.length; i += 200) {
      const batch = missing.slice(i, i + 200);
      const res = await fetchImpl(`${OSM_API}?nodes=${batch.join(',')}`, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`OpenStreetMap respondió ${res.status}`);
      const data = await res.json();
      for (const id of batch) known.set(id, null);
      for (const el of data.elements || []) {
        const t = el.tags || {};
        if (t.barrier === 'toll_booth') known.set(el.id, { lat: el.lat, lng: el.lon, tags: t });
      }
      if (known.size > 300000) known.clear();
    }
  }
  return {
    /** Cabinas atravesadas, en el orden del recorrido: [{ key, lat, lng, name, operator, index }] */
    async boothsOn(nodeIds) {
      await lookup(nodeIds);
      const out = [];
      nodeIds.forEach((id, index) => {
        const b = known.get(id);
        if (b) out.push({ key: String(id), lat: b.lat, lng: b.lng, name: b.tags.name || null, operator: b.tags.operator || null, index });
      });
      return out;
    },
  };
}

/** Sentido del cruce: si después de la cabina el recorrido se acerca al centro porteño, va "hacia Capital". */
export function crossingDirection(coords, booth) {
  if (!coords?.length) return 'ambos';
  let best = 0;
  let bestD = Infinity;
  coords.forEach(([lat, lng], i) => {
    const d = meters({ lat, lng }, booth);
    if (d < bestD) { bestD = d; best = i; }
  });
  const before = coords[Math.max(0, best - 5)];
  const after = coords[Math.min(coords.length - 1, best + 5)];
  const db = meters({ lat: before[0], lng: before[1] }, CABA_CENTER);
  const da = meters({ lat: after[0], lng: after[1] }, CABA_CENTER);
  return da < db ? 'hacia_capital' : 'hacia_provincia';
}

/**
 * Asocia cada cabina a una plaza (la crea si es nueva: las cabinas a menos de 400 m del mismo operador
 * son la misma plaza). Devuelve los cruces: [{ plazaId, name, direction }].
 */
export async function resolveCrossings(db, booths) {
  const crossings = [];
  for (const b of booths) {
    let plazaId;
    const { rows: [known] } = await db.query('SELECT plaza_id FROM toll_booths WHERE key = $1', [b.key]);
    if (known) plazaId = known.plaza_id;
    else {
      const { rows: plazas } = await db.query('SELECT id, lat, lng, operator FROM toll_plazas');
      const near = plazas.find((p) => meters(p, b) < 400 && (!p.operator || !b.operator || p.operator === b.operator));
      if (near) plazaId = near.id;
      else {
        const name = b.name || `Peaje ${b.operator || ''}${b.street ? ` · ${b.street}` : ''}`.replace(/\s+/g, ' ').trim();
        const { rows: [p] } = await db.query(
          'INSERT INTO toll_plazas (name, operator, lat, lng, source) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [name, b.operator, b.lat, b.lng, b.key.startsWith('prueba-') ? 'prueba' : 'osm'],
        );
        plazaId = p.id;
      }
      await db.query('INSERT INTO toll_booths (key, plaza_id, lat, lng) VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO NOTHING', [b.key, plazaId, b.lat, b.lng]);
    }
    // Varias cabinas seguidas de la misma plaza (carriles) son un solo cruce.
    const last = crossings[crossings.length - 1];
    if (last && last.plazaId === plazaId && last.direction === b.direction) continue;
    crossings.push({ plazaId, direction: b.direction || 'ambos' });
  }
  if (!crossings.length) return [];
  const { rows } = await db.query('SELECT id, name FROM toll_plazas WHERE id = ANY($1)', [crossings.map((c) => c.plazaId)]);
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return crossings.map((c) => ({ ...c, name: names.get(c.plazaId) || 'Peaje' }));
}

/** Tarifas cargadas para un conjunto de plazas. */
export async function loadRates(db, plazaIds) {
  if (!plazaIds.length) return [];
  const { rows } = await db.query(
    `SELECT plaza_id, direction, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end", amount
       FROM toll_rates WHERE plaza_id = ANY($1)`,
    [plazaIds],
  );
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

const inBand = (r, time) => {
  const t = timeToMinutes(time);
  const s = timeToMinutes(r.start);
  const e = timeToMinutes(r.end);
  return s <= e ? t >= s && t < e : t >= s || t < e; // franja que cruza la medianoche
};

/**
 * Importe de cada cruce a una hora dada (o sin hora: tarifa general, o la más baja si solo hay franjas).
 * Devuelve { items: [{ plazaId, name, direction, amount|null }], total, pending, varies }.
 */
export function priceCrossings(crossings, rates, time = null) {
  let pending = false;
  let varies = false;
  const items = crossings.map((c) => {
    const own = rates.filter((r) => r.plaza_id === c.plazaId && (r.direction === c.direction || r.direction === 'ambos'));
    // Primero la tarifa del sentido exacto, después la de "ambos sentidos".
    const pick = (list) => list.find((r) => r.direction === c.direction) || list.find((r) => r.direction === 'ambos');
    const banded = own.filter((r) => r.start);
    const general = own.filter((r) => !r.start);
    let rate = null;
    if (time) rate = pick(banded.filter((r) => inBand(r, time))) || pick(general);
    else {
      rate = pick(general);
      if (banded.length) {
        varies = true;
        if (!rate) rate = banded.reduce((m, r) => (m && m.amount <= r.amount ? m : r), null);
      }
    }
    if (!rate) pending = true;
    return { plazaId: c.plazaId, name: c.name, direction: c.direction, amount: rate ? rate.amount : null };
  });
  const total = items.reduce((s, i) => s + (i.amount || 0), 0);
  return { items, total, pending, varies };
}

export const timeOf = (date) => localParts(date).time;
