// Turnos calculados para un recorrido concreto.
//
// Un horario se ofrece solo si:
//  1. Nicolas llega a buscar al pasajero a tiempo:
//     fin del viaje anterior + margen + manejo hasta el nuevo origen ≤ hora pedida.
//     (Si es el primero del día: inicio de la jornada + manejo desde la base ≤ hora pedida.)
//  2. Después llega a su próxima reserva:
//     hora pedida + duración del viaje + margen + manejo hasta la siguiente búsqueda ≤ hora de esa reserva.
//  Además: dentro de la jornada (el pasajero llega a destino antes del cierre), sin bloqueos,
//  con la anticipación mínima y dentro de los días que se pueden reservar.
//
// Todo se calcula en minutos; solo los horarios que se ofrecen van de media en media hora.
// Cuentan los viajes confirmados (web y cargados por el chofer) y las retenciones de pago vigentes.
import { getSettings, getWeeklyHours } from './settings.js';
import { windowsForDate } from './availability.js';
import { AppError } from './errors.js';
import {
  now as clockNow, localToDate, localParts, addDays, addMinutes, minutesToTime, formatTime, formatLongDate,
} from './time.js';

/** Minutos que se suponen si un viaje cargado a mano no tiene la ubicación en el mapa. */
export const UNKNOWN_LEG_MIN = 30;

const MS_MIN = 60000;

/**
 * Tiempo de manejo previsto: lo que da el mapa más un colchón por contratiempos
 * (porcentaje configurable, con un mínimo de minutos). Los tiempos de los lugares de prueba
 * ya son los definitivos y no llevan colchón.
 */
export function withBuffer(settings, rawMin, { test = false } = {}) {
  if (!rawMin || test) return rawMin;
  const extra = Math.max(settings.buffer_min ?? 0, Math.ceil((rawMin * (settings.buffer_pct ?? 0)) / 100));
  return rawMin + extra;
}
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;
const pt = (lat, lng) => (lat == null || lng == null ? null : { lat: Number(lat), lng: Number(lng) });

// ───────────── Datos del día ─────────────

/** Jornada, bloqueos y viajes de una fecha (hora argentina). */
export async function loadDay(db, date, { excludeBookingId = null } = {}) {
  const settings = await getSettings(db);
  const hours = await getWeeklyHours(db);
  const from = localToDate(date, '00:00');
  const to = localToDate(addDays(date, 1), '00:00');
  const { rows: trips } = await db.query(
    `SELECT id, start_at, end_at, origin_lat, origin_lng, dest_lat, dest_lng, status
       FROM bookings
      WHERE (status = 'confirmed' OR (status = 'hold' AND hold_expires_at > $3))
        AND start_at >= $1 AND start_at < $2
        AND ($4::uuid IS NULL OR id <> $4::uuid)
      ORDER BY start_at`,
    [from, to, clockNow(), excludeBookingId],
  );
  const { rows: blocks } = await db.query(
    `SELECT lower(period) AS start, upper(period) AS "end" FROM blocks WHERE period && tstzrange($1, $2)`,
    [from, to],
  );
  return {
    date,
    settings,
    windows: windowsForDate(hours, date),
    blocks,
    trips: trips.map((t) => ({
      id: t.id,
      start: t.start_at,
      end: t.end_at,
      origin: pt(t.origin_lat, t.origin_lng),
      dest: pt(t.dest_lat, t.dest_lng),
    })),
    base: pt(settings.base_lat, settings.base_lng),
    now: clockNow(),
  };
}

// ───────────── Tiempos de manejo ─────────────

/**
 * Calcula (una sola vez) los tramos que Nicolas maneja vacío para este recorrido:
 * desde la base y desde el destino de cada viaje del día hasta el nuevo origen,
 * y desde el nuevo destino hasta la búsqueda de cada viaje del día.
 */
export async function computeLegs(maps, day, origin, dest, memo = new Map()) {
  const travel = (a, b) => travelMinutes(maps, a, b, memo, day.settings);
  const legs = { fromBase: 0, toNew: new Map(), toNext: new Map(), estimated: false };
  const jobs = [];
  if (day.base) jobs.push(travel(day.base, origin).then((m) => { legs.fromBase = m; }));
  for (const t of day.trips) {
    if (t.dest) jobs.push(travel(t.dest, origin).then((m) => legs.toNew.set(t.id, m)));
    else { legs.toNew.set(t.id, UNKNOWN_LEG_MIN); legs.estimated = true; }
    if (t.origin) jobs.push(travel(dest, t.origin).then((m) => legs.toNext.set(t.id, m)));
    else { legs.toNext.set(t.id, UNKNOWN_LEG_MIN); legs.estimated = true; }
  }
  await Promise.all(jobs);
  return legs;
}

async function travelMinutes(maps, a, b, memo, settings) {
  if (Math.abs(a.lat - b.lat) < 5e-4 && Math.abs(a.lng - b.lng) < 5e-4) return 0; // mismo lugar (~50 m)
  const key = `${a.lat.toFixed(5)},${a.lng.toFixed(5)}>${b.lat.toFixed(5)},${b.lng.toFixed(5)}`;
  if (!memo.has(key)) {
    memo.set(key, (async () => {
      let r;
      try { r = await maps.route(a, b); } catch { r = { ok: false }; }
      if (r.ok) return withBuffer(settings, Math.max(1, Math.ceil(r.durationSeconds / 60)), { test: r.test });
      if (r.code === 'same_place') return 0;
      memo.delete(key);
      throw new AppError(503, 'travel_unavailable', 'No pudimos calcular el tiempo de manejo entre los viajes de ese día. Probá de nuevo en un momento.');
    })());
  }
  return memo.get(key);
}

// ───────────── Reglas ─────────────

/**
 * Evalúa un horario de búsqueda `start` para un viaje de `durationMin` minutos.
 * Devuelve { ok, reason, readyAt, dropoff, nextDeadline }.
 */
export function evaluateSlot(day, legs, start, durationMin) {
  const { settings } = day;
  const margin = settings.margin_min;
  const dropoff = addMinutes(start, durationMin);
  const result = (ok, reason, extra = {}) => ({ ok, reason, dropoff, ...extra });

  if (start < addMinutes(day.now, settings.min_notice_min)) return result(false, 'past');
  if (day.date > addDays(localParts(day.now).date, settings.horizon_days)) return result(false, 'closed');

  const win = day.windows.find((w) => start >= w.start && start < w.end);
  if (!win) return result(false, 'closed');
  if (dropoff > win.end) return result(false, 'too_long');
  if (day.blocks.some((b) => overlaps(start, addMinutes(dropoff, margin), b.start, b.end))) return result(false, 'blocked');

  // Viaje anterior (el último que empieza a esta hora o antes) y siguiente.
  let prev = null;
  let next = null;
  for (const t of day.trips) {
    if (t.start <= start) prev = t;
    else if (!next) next = t;
  }

  // 1. ¿Llega a buscar al pasajero?
  const readyAt = prev
    ? addMinutes(prev.end, margin + legs.toNew.get(prev.id))
    : addMinutes(win.start, legs.fromBase);
  if (readyAt > start) return result(false, prev ? 'cant_arrive' : 'cant_arrive_first', { readyAt });

  // 2. ¿Llega después a la reserva siguiente?
  if (next) {
    const nextArrival = addMinutes(dropoff, margin + legs.toNext.get(next.id));
    if (nextArrival > next.start) return result(false, 'next_conflict', { readyAt, nextArrival, nextStart: next.start });
    return result(true, null, { readyAt, nextArrival, nextStart: next.start });
  }
  return result(true, null, { readyAt });
}

/** Salidas de la grilla pública (cada `slot_step_min`) dentro de la jornada del día. */
export function gridTimes(day) {
  const step = day.settings.slot_step_min;
  const out = [];
  for (const w of day.windows) {
    for (let m = w.startMin; m < w.endMin; m += step) out.push(minutesToTime(m));
  }
  return out;
}

export const REASON_MESSAGES = {
  past: 'Ese horario ya no se puede reservar.',
  closed: 'Ese horario está fuera de los días y horarios de trabajo.',
  too_long: 'El viaje terminaría después del horario de trabajo.',
  blocked: 'El chofer no está disponible en ese horario.',
  cant_arrive: 'El chofer no llega a buscarte a esa hora porque viene de otro viaje.',
  cant_arrive_first: 'El chofer no llega a buscarte tan temprano.',
  next_conflict: 'Ese horario no le permite al chofer llegar a su viaje siguiente.',
  busy: 'Ese horario ya no está disponible.',
};

// ───────────── Disponibilidad para un recorrido ─────────────

const quotePoints = (q) => ({ origin: pt(q.origin_lat, q.origin_lng), dest: pt(q.dest_lat, q.dest_lng) });

/** Horarios que Nicolas realmente puede cumplir para este recorrido en una fecha. */
export async function routeSlots(deps, quote, date, { excludeBookingId = null, memo = new Map() } = {}) {
  const day = await loadDay(deps.db, date, { excludeBookingId });
  const { origin, dest } = quotePoints(quote);
  const legs = await computeLegs(deps.maps, day, origin, dest, memo);
  const slots = [];
  for (const time of gridTimes(day)) {
    const ev = evaluateSlot(day, legs, localToDate(date, time), quote.duration_min);
    if (ev.ok) slots.push({ time, arrival: formatTime(ev.dropoff) });
  }
  return { date, slots, estimated: legs.estimated };
}

/** Primer día (desde `fromDate`) con algún horario para este recorrido. */
export async function nextAvailable(deps, quote, fromDate, { days = 14, excludeBookingId = null, memo = new Map() } = {}) {
  const settings = await getSettings(deps.db);
  const last = addDays(localParts(clockNow()).date, settings.horizon_days);
  for (let i = 0; i < days; i++) {
    const date = addDays(fromDate, i);
    if (date > last) break;
    const { slots } = await routeSlots(deps, quote, date, { excludeBookingId, memo });
    if (slots.length) return suggestion(date, slots[0].time);
  }
  return null;
}

export function suggestion(date, time) {
  const label = formatLongDate(localToDate(date, time));
  return { date, time, label: `${label.charAt(0).toUpperCase()}${label.slice(1)} · ${time} h` };
}

/**
 * Disponibilidad completa para la página del pasajero: horarios del día elegido y,
 * si no hay ninguno, el próximo horario compatible con el mismo recorrido.
 */
export async function routeAvailability(deps, quote, date, opts = {}) {
  const memo = new Map();
  const day = await routeSlots(deps, quote, date, { ...opts, memo });
  let next = null;
  if (!day.slots.length) next = await nextAvailable(deps, quote, addDays(date, 1), { ...opts, memo });
  return { ...day, next };
}

/** Revalida un viaje completo (se usa dentro de la transacción con el candado de agenda). */
export async function checkTrip(deps, c, quote, start, { excludeBookingId = null } = {}) {
  const { date } = localParts(start);
  const day = await loadDay(c, date, { excludeBookingId });
  const { origin, dest } = quotePoints(quote);
  const legs = await computeLegs(deps.maps, day, origin, dest);
  return { ...evaluateSlot(day, legs, start, quote.duration_min), day };
}

/** Candado de agenda: un solo vehículo, así que las reservas se evalúan de a una. */
export async function lockAgenda(c) {
  await c.query('SELECT pg_advisory_xact_lock(7311001)');
}

export const minutesBetween = (a, b) => Math.round((b - a) / MS_MIN);
