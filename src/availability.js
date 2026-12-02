// Disponibilidad de la agenda: horarios habituales, bloqueos y viajes ocupados.
import { getSettings, getWeeklyHours } from './settings.js';
import {
  now as clockNow, localToDate, localParts, addDays, weekdayOf, daysInMonth,
  timeToMinutes, minutesToTime, addMinutes,
} from './time.js';

/** Marca como vencidas las retenciones cuyo plazo pasó (libera la franja). */
export async function expireHolds(db) {
  await db.query(
    `UPDATE bookings SET status = 'expired'
      WHERE status = 'hold' AND hold_expires_at <= $1`,
    [clockNow()],
  );
}

/** Carga todo lo necesario para evaluar la agenda entre dos instantes. */
export async function loadAgenda(db, from, to, { excludeBookingId = null } = {}) {
  // Consultas en serie: dentro de una transacción comparten una sola conexión.
  const settings = await getSettings(db);
  const hours = await getWeeklyHours(db);
  const occ = await db.query(
    `SELECT id, lower(occupied) AS start, upper(occupied) AS "end"
       FROM bookings
      WHERE (status = 'confirmed' OR (status = 'hold' AND hold_expires_at > $3))
        AND occupied && tstzrange($1, $2)
        AND ($4::uuid IS NULL OR id <> $4::uuid)`,
    [from, to, clockNow(), excludeBookingId],
  );
  const blk = await db.query(
    `SELECT id, lower(period) AS start, upper(period) AS "end", reason
       FROM blocks WHERE period && tstzrange($1, $2)`,
    [from, to],
  );
  return { settings, hours, occupied: occ.rows, blocks: blk.rows, now: clockNow() };
}

/** Franjas de trabajo de una fecha (hora argentina) como instantes. */
export function windowsForDate(hours, dateStr) {
  const wd = weekdayOf(dateStr);
  return hours
    .filter((h) => h.weekday === wd)
    .map((h) => ({
      startMin: timeToMinutes(h.start),
      endMin: timeToMinutes(h.end),
      start: localToDate(dateStr, h.start),
      end: localToDate(dateStr, h.end),
    }));
}

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

function earliestAllowed(ctx) {
  return addMinutes(ctx.now, ctx.settings.min_notice_min);
}

function lastBookableDate(ctx) {
  return addDays(localParts(ctx.now).date, ctx.settings.horizon_days);
}

/** Horarios de salida posibles de un día, con su estado. */
export function slotsForDate(ctx, dateStr) {
  const step = ctx.settings.slot_step_min;
  const minStart = earliestAllowed(ctx);
  const beyond = dateStr > lastBookableDate(ctx);
  const slots = [];
  for (const w of windowsForDate(ctx.hours, dateStr)) {
    for (let m = w.startMin; m < w.endMin; m += step) {
      const time = minutesToTime(m);
      const start = localToDate(dateStr, time);
      const end = addMinutes(start, step);
      let status = 'free';
      if (beyond) status = 'closed';
      else if (start < minStart) status = 'past';
      else if (ctx.blocks.some((b) => overlaps(start, end, b.start, b.end))) status = 'blocked';
      else if (ctx.occupied.some((o) => overlaps(start, end, o.start, o.end))) status = 'busy';
      slots.push({ time, status });
    }
  }
  return slots;
}

export async function getDaySlots(db, dateStr) {
  const from = localToDate(dateStr, '00:00');
  const to = localToDate(addDays(dateStr, 1), '00:00');
  const ctx = await loadAgenda(db, from, to);
  return slotsForDate(ctx, dateStr);
}

/** Estado de cada día de un mes: available | full | closed | past */
export async function getMonthCalendar(db, year, month) {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const n = daysInMonth(year, month);
  const from = localToDate(first, '00:00');
  const to = localToDate(addDays(first, n), '00:00');
  const ctx = await loadAgenda(db, from, to);
  const today = localParts(ctx.now).date;
  const days = [];
  for (let d = 0; d < n; d++) {
    const date = addDays(first, d);
    let status;
    let free = 0;
    if (date < today) status = 'past';
    else {
      const slots = slotsForDate(ctx, date);
      free = slots.filter((s) => s.status === 'free').length;
      if (free > 0) status = 'available';
      else if (slots.some((s) => s.status === 'busy')) status = 'full';
      else status = 'closed';
    }
    days.push({ date, status, free });
  }
  return { year, month, today, lastDate: lastBookableDate(ctx), days };
}

/**
 * ¿Entra un viaje completo que sale en `start` y dura `durationMin`?
 * Ocupa [salida, llegada + margen) y debe terminar dentro del horario de trabajo.
 */
export function checkFit(ctx, start, durationMin, marginMin) {
  const end = addMinutes(start, durationMin);
  const occEnd = addMinutes(end, marginMin);
  const { date, time } = localParts(start);
  if (start < earliestAllowed(ctx)) return { ok: false, reason: 'past' };
  if (date > lastBookableDate(ctx)) return { ok: false, reason: 'closed' };
  const startMin = timeToMinutes(time);
  const win = windowsForDate(ctx.hours, date).find((w) => startMin >= w.startMin && startMin < w.endMin);
  if (!win) return { ok: false, reason: 'closed' };
  if (end > win.end) return { ok: false, reason: 'too_long', windowEnd: win.end };
  if (ctx.blocks.some((b) => overlaps(start, occEnd, b.start, b.end))) return { ok: false, reason: 'blocked' };
  if (ctx.occupied.some((o) => overlaps(start, occEnd, o.start, o.end))) return { ok: false, reason: 'busy' };
  return { ok: true, end, occEnd };
}

export async function checkFitDb(db, start, durationMin, marginMin, opts = {}) {
  const from = addMinutes(start, -24 * 60);
  const to = addMinutes(start, durationMin + marginMin + 24 * 60);
  const ctx = await loadAgenda(db, from, to, opts);
  return checkFit(ctx, start, durationMin, marginMin);
}

/** Horarios cercanos al pedido en los que el viaje completo sí entra. */
export async function suggestAlternatives(db, start, durationMin, marginMin, { limit = 6, days = 7, excludeBookingId = null } = {}) {
  const baseDate = localParts(start).date;
  const from = localToDate(addDays(baseDate, -1), '00:00');
  const to = localToDate(addDays(baseDate, days + 2), '00:00');
  const ctx = await loadAgenda(db, from, to, { excludeBookingId });
  const candidates = [];
  for (let i = 0; i <= days; i++) {
    const date = addDays(baseDate, i);
    for (const s of slotsForDate(ctx, date)) {
      if (s.status !== 'free') continue;
      const st = localToDate(date, s.time);
      if (checkFit(ctx, st, durationMin, marginMin).ok) {
        candidates.push({ date, time: s.time, diff: Math.abs(st - start) });
      }
    }
  }
  // Primero el mismo día (lo más cercano a la hora pedida), después los días siguientes.
  candidates.sort((a, b) => (a.date === baseDate) === (b.date === baseDate) ? (a.date === b.date ? a.diff - b.diff : a.date.localeCompare(b.date)) : (a.date === baseDate ? -1 : 1));
  return candidates.slice(0, limit).map(({ date, time }) => ({ date, time }));
}
