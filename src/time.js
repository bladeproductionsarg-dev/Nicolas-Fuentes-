// Fechas y horas en la zona horaria de Argentina.
export const TZ = 'America/Argentina/Buenos_Aires';

let fixedNow = null;
/** Reloj de la app (las pruebas pueden fijarlo). */
export function now() {
  return fixedNow ? new Date(fixedNow) : new Date();
}
export function setNow(date) {
  fixedNow = date ? new Date(date).getTime() : null;
}

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function parts(date) {
  const o = {};
  for (const p of partsFmt.formatToParts(date)) o[p.type] = p.value;
  return o;
}

function offsetMinutes(date) {
  const p = parts(date);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** 'YYYY-MM-DD' + 'HH:MM' (hora argentina) → Date */
export function localToDate(dateStr, timeStr = '00:00') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off = offsetMinutes(new Date(guess));
  let result = guess - off * 60000;
  const off2 = offsetMinutes(new Date(result));
  if (off2 !== off) result = guess - off2 * 60000;
  return new Date(result);
}

/** Date → { date: 'YYYY-MM-DD', time: 'HH:MM', weekday } en hora argentina */
export function localParts(date) {
  const p = parts(date);
  const dateStr = `${p.year}-${p.month}-${p.day}`;
  return { date: dateStr, time: `${p.hour}:${p.minute}`, weekday: weekdayOf(dateStr) };
}

export function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}
export function isValidTime(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

export function timeToMinutes(t) {
  const [h, m] = String(t).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
}
export function minutesToTime(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
export function addMinutes(date, min) {
  return new Date(date.getTime() + min * 60000);
}

const longDate = new Intl.DateTimeFormat('es-AR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const hhmm = new Intl.DateTimeFormat('es-AR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "jueves 3 de diciembre" */
export function formatLongDate(date) {
  return longDate.format(date);
}
/** "09:30" */
export function formatTime(date) {
  return hhmm.format(date);
}

export function formatArs(amount) {
  const n = Math.round(Number(amount));
  return '$' + n.toLocaleString('es-AR');
}
