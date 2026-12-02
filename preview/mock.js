// Servidor simulado EN EL NAVEGADOR, solo para la vista previa publicada (sin base de datos real).
// Reproduce las mismas rutas /api/* que el servidor Node con datos en memoria.
// Reutiliza la lógica pura del proyecto: horarios, ajuste del viaje, mapas demo y textos de los mensajes.
import { slotsForDate, checkFit } from '../src/availability.js';
import { createDemoMaps } from '../src/maps/demo.js';
import { buildMessage } from '../src/messaging/index.js';
import {
  now, localToDate, localParts, addDays, addMinutes, daysInMonth, isValidDate, isValidTime,
  formatLongDate, formatTime, formatArs, timeToMinutes,
} from '../src/time.js';

const maps = createDemoMaps();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const rid = (n = 8) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPH[b % ALPH.length]).join('');

const db = {
  settings: { business_name: 'Viajes Privados', business_phone: null, driver_phone: '5491155551234', rate_per_km: 1000, margin_min: 15, slot_step_min: 60, min_notice_min: 60, hold_min: 15, horizon_days: 60 },
  hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '08:00', end: '20:00' })),
  blocks: [], quotes: new Map(), bookings: [], checkouts: new Map(), payments: [], notifications: [], loggedIn: false, blockSeq: 1, notifSeq: 1,
};

class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); Object.assign(this, { status, code }, extra); }
}

function normalizeArPhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('54')) { d = d.slice(2); if (d.startsWith('9')) d = d.slice(1); }
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 12) for (const a of [2, 3, 4]) if (d.slice(a, a + 2) === '15') { d = d.slice(0, a) + d.slice(a + 2); break; }
  return d.length === 10 ? `549${d}` : null;
}
function formatPhone(p) {
  if (!p) return '';
  const area = p.startsWith('54911') ? '11' : p.slice(3, 6);
  const rest = p.slice(3 + area.length);
  return `+54 9 ${area} ${rest.slice(0, -4)}-${rest.slice(-4)}`;
}

function expireHolds() {
  for (const b of db.bookings) if (b.status === 'hold' && b.hold_expires_at <= now()) b.status = 'expired';
}
function ctxFor(excludeId = null) {
  const t = now();
  return {
    settings: db.settings, hours: db.hours, now: t,
    occupied: db.bookings.filter((b) => b.id !== excludeId && (b.status === 'confirmed' || (b.status === 'hold' && b.hold_expires_at > t))).map((b) => ({ start: b.start_at, end: b.occ_end })),
    blocks: db.blocks,
  };
}
const MSG = {
  past: 'Ese horario ya no se puede reservar.',
  closed: 'Ese horario está fuera de los días y horarios de trabajo.',
  too_long: 'El viaje es demasiado largo para ese horario: terminaría después del horario de trabajo.',
  blocked: 'El chofer no está disponible en ese horario.',
  busy: 'El viaje completo no entra en ese horario porque se superpone con otro viaje.',
};
function suggestions(start, dur, margin, excludeId) {
  const ctx = ctxFor(excludeId);
  const base = localParts(start).date;
  const out = [];
  for (let i = 0; i <= 7; i++) {
    const date = addDays(base, i);
    for (const s of slotsForDate(ctx, date)) {
      if (s.status !== 'free') continue;
      const st = localToDate(date, s.time);
      if (checkFit(ctx, st, dur, margin).ok) out.push({ date, time: s.time, diff: Math.abs(st - start) });
    }
  }
  out.sort((a, b) => (a.date === base) === (b.date === base) ? (a.date === b.date ? a.diff - b.diff : a.date.localeCompare(b.date)) : (a.date === base ? -1 : 1));
  return out.slice(0, 6).map(({ date, time }) => ({ date, time, label: `${cap(formatLongDate(localToDate(date, time)))} · ${time} h` }));
}

async function createQuote({ originId, destinationId }) {
  if (!originId) throw new HttpError(400, 'origin_missing', 'Elegí la dirección de partida de la lista de sugerencias.', { field: 'origin' });
  if (!destinationId) throw new HttpError(400, 'destination_missing', 'Elegí la dirección de destino de la lista de sugerencias.', { field: 'destination' });
  const o = await maps.resolve(originId);
  const d = await maps.resolve(destinationId);
  for (const [r, field, label] of [[o, 'origin', 'de partida'], [d, 'destination', 'de destino']]) {
    if (!r.ok && r.code === 'not_precise') throw new HttpError(422, 'not_precise', `A la dirección ${label} le falta la altura (el número de la calle). Escribí calle y número, por ejemplo "San Martín 100", y elegila de la lista.`, { field });
    if (!r.ok) throw new HttpError(422, 'not_found', `No encontramos la dirección ${label}.`, { field });
  }
  const route = await maps.route(o.place, d.place);
  if (!route.ok) throw new HttpError(422, 'same_place', 'La dirección de partida y la de destino son la misma. Corregí una de las dos.', { field: 'destination' });
  const km = Math.round(route.distanceMeters / 100) / 10;
  const q = {
    id: crypto.randomUUID(), origin_label: o.place.label, origin_lat: o.place.lat, origin_lng: o.place.lng,
    dest_label: d.place.label, dest_lat: d.place.lat, dest_lng: d.place.lng, distance_km: km,
    duration_min: Math.max(10, Math.ceil(route.durationSeconds / 300) * 5), rate_per_km: db.settings.rate_per_km,
    total_ars: Math.round(km * db.settings.rate_per_km), expires_at: addMinutes(now(), 45),
  };
  db.quotes.set(q.id, q);
  return q;
}
const quoteView = (q) => ({
  id: q.id, origin: q.origin_label, destination: q.dest_label, distanceKm: q.distance_km, durationMin: q.duration_min,
  ratePerKm: q.rate_per_km, total: q.total_ars, totalLabel: formatArs(q.total_ars), rateLabel: formatArs(q.rate_per_km), marginMin: db.settings.margin_min,
});
function fitFor(q, date, time, excludeId = null) {
  const start = localToDate(date, time);
  const f = checkFit(ctxFor(excludeId), start, q.duration_min, db.settings.margin_min);
  if (f.ok) return { ok: true, arrival: formatTime(f.end), f, start };
  return { ok: false, reason: f.reason, message: MSG[f.reason], suggestions: suggestions(start, q.duration_min, db.settings.margin_min, excludeId), start };
}

function insertBooking(b) {
  // Misma regla que la restricción de exclusión de PostgreSQL.
  const t = now();
  const clash = db.bookings.some((x) => x.id !== b.id && (x.status === 'confirmed' || (x.status === 'hold' && x.hold_expires_at > t)) && x.start_at < b.occ_end && b.start_at < x.occ_end);
  if (clash) throw new HttpError(409, 'not_available', MSG.busy, { reason: 'busy' });
  db.bookings.push(b);
  return b;
}
function openCheckout(b) {
  const id = `demo_chk_${rid(6)}`;
  db.checkouts.set(id, { id, booking_id: b.id, amount: b.total_ars, url: `/demo/pago/${id}`, created: now() });
  b.checkout_id = id;
  return `/demo/pago/${id}`;
}
function findBooking(code, token) {
  const b = db.bookings.find((x) => x.code === String(code || '').toUpperCase());
  if (!b || b.access_token !== token) throw new HttpError(404, 'not_found', 'No encontramos esa reserva. Revisá el enlace.');
  return b;
}
function enqueue(b, kind) {
  for (const recipient of ['passenger', 'driver']) {
    if (db.notifications.some((n) => n.booking_id === b.id && n.recipient === recipient && n.kind === kind)) continue;
    const m = buildMessage(b, db.settings, recipient, kind);
    db.notifications.unshift({ id: db.notifSeq++, booking_id: b.id, code: b.code, recipient, kind, body: m.body, status: 'pending', attempts: 0, to_phone: recipient === 'passenger' ? b.passenger_phone : null, created_at: now() });
  }
}
function dispatch() {
  for (const n of db.notifications.filter((x) => x.status === 'pending')) sendOne(n);
}
function sendOne(n) {
  n.attempts++;
  const to = n.recipient === 'driver' ? db.settings.driver_phone : n.to_phone;
  n.to_phone = to;
  if (!to || to.endsWith('0000')) { n.status = 'failed'; n.last_error = to ? 'Envío simulado con error (número terminado en 0000)' : 'Falta el celular del chofer (cargalo en Ajustes)'; }
  else { n.status = 'sent'; n.last_error = null; }
}

function applyPayment(p) {
  const b = db.bookings.find((x) => x.id === p.booking_id);
  if (!db.payments.includes(p)) db.payments.push(p);
  if (!b) return 'unknown_booking';
  if (p.status === 'approved') {
    if (b.status === 'confirmed' || b.status === 'conflict') {
      if (b.paid_payment_id && b.paid_payment_id !== p.id) { p.review_reason = 'Pago duplicado: el viaje ya estaba pagado con otro cobro'; return 'duplicate_payment'; }
      return b.status === 'confirmed' ? 'already_confirmed' : 'already_conflict';
    }
    for (const x of db.bookings) if (x.id !== b.id && x.status === 'hold' && x.hold_expires_at <= now()) x.status = 'expired';
    const blocked = db.blocks.some((k) => k.start < b.occ_end && b.start_at < k.end);
    const prev = b.status;
    b.status = 'hold'; b.hold_expires_at = addMinutes(now(), 1);
    const clash = db.bookings.some((x) => x.id !== b.id && (x.status === 'confirmed' || (x.status === 'hold' && x.hold_expires_at > now())) && x.start_at < b.occ_end && b.start_at < x.occ_end);
    b.status = prev;
    if (!blocked && !clash) {
      Object.assign(b, { status: 'confirmed', payment_status: 'approved', hold_expires_at: null, paid_payment_id: p.id });
      enqueue(b, 'confirmed'); dispatch();
      return 'confirmed';
    }
    Object.assign(b, { status: 'conflict', payment_status: 'approved', paid_payment_id: p.id, hold_expires_at: null, review_reason: 'Pago aprobado cuando el horario ya estaba ocupado: coordinar otro horario o devolver el dinero' });
    enqueue(b, 'conflict'); dispatch();
    return 'conflict';
  }
  if (p.status === 'in_process') { if (['hold', 'expired'].includes(b.status)) b.payment_status = 'pending'; return 'pending'; }
  if (p.status === 'rejected') { if (['hold', 'expired'].includes(b.status) && b.payment_status !== 'approved') b.payment_status = 'rejected'; return 'rejected'; }
  return 'ignored';
}

function publicView(b) {
  const expired = b.status === 'hold' && b.hold_expires_at <= now();
  const status = expired ? 'expired' : b.status;
  return {
    code: b.code, status, paymentStatus: b.payment_status, date: localParts(b.start_at).date, time: formatTime(b.start_at),
    dateLabel: cap(formatLongDate(b.start_at)), arrival: formatTime(b.end_at), origin: b.origin_label, destination: b.dest_label,
    distanceKm: b.distance_km, durationMin: b.duration_min, rateLabel: b.rate_per_km ? formatArs(b.rate_per_km) : null,
    total: b.total_ars, totalLabel: formatArs(b.total_ars), passengerName: b.passenger_name,
    holdExpiresAt: status === 'hold' ? b.hold_expires_at : null, holdExpiresLabel: status === 'hold' ? formatTime(b.hold_expires_at) : null,
    checkoutUrl: status === 'hold' && b.checkout_id ? `/demo/pago/${b.checkout_id}` : null,
    businessName: db.settings.business_name, businessPhone: db.settings.business_phone,
  };
}
function driverView(b) {
  return {
    id: b.id, code: b.code, source: b.source, status: b.status, paymentStatus: b.payment_status, date: localParts(b.start_at).date,
    time: formatTime(b.start_at), arrival: formatTime(b.end_at), passengerName: b.passenger_name, passengerPhone: b.passenger_phone,
    passengerPhoneLabel: formatPhone(b.passenger_phone), origin: b.origin_label, originLat: b.origin_lat, originLng: b.origin_lng,
    destination: b.dest_label, distanceKm: b.distance_km, durationMin: b.duration_min, total: b.total_ars, totalLabel: formatArs(b.total_ars),
    holdExpiresLabel: b.status === 'hold' ? formatTime(b.hold_expires_at) : null, notes: b.notes, reviewReason: b.review_reason,
  };
}
function agenda(date) {
  expireHolds();
  const from = localToDate(date, '00:00');
  const to = addMinutes(from, 1440);
  return db.bookings.filter((b) => b.start_at >= from && b.start_at < to && ['hold', 'confirmed', 'conflict'].includes(b.status)).sort((a, b) => a.start_at - b.start_at).map(driverView);
}
function blockView(b) {
  const s = localParts(b.start);
  const allDay = s.time === '00:00' && localParts(b.end).time === '00:00';
  const last = new Date(b.end.getTime() - 1);
  return {
    id: b.id, reason: b.reason, allDay,
    label: allDay ? (localParts(last).date === s.date ? `${formatLongDate(b.start)} · todo el día` : `Del ${formatLongDate(b.start)} al ${formatLongDate(last)}`) : `${formatLongDate(b.start)} · ${formatTime(b.start)} a ${formatTime(b.end)} h`,
  };
}
function settingsView() {
  const s = db.settings;
  return {
    businessName: s.business_name, businessPhone: s.business_phone, driverPhone: s.driver_phone, driverPhoneLabel: formatPhone(s.driver_phone),
    ratePerKm: s.rate_per_km, marginMin: s.margin_min, slotStepMin: s.slot_step_min, minNoticeMin: s.min_notice_min, holdMin: s.hold_min, horizonDays: s.horizon_days,
    integrations: { maps: 'demo', payments: 'demo', messaging: 'demo' },
  };
}
function makeBooking(q, start, fields) {
  const end = addMinutes(start, q.duration_min);
  return {
    id: crypto.randomUUID(), code: newCode(), access_token: rid(12), start_at: start, end_at: end, occ_end: addMinutes(end, db.settings.margin_min),
    origin_label: q.origin_label, origin_lat: q.origin_lat, origin_lng: q.origin_lng, dest_label: q.dest_label, dest_lat: q.dest_lat, dest_lng: q.dest_lng,
    distance_km: q.distance_km, duration_min: q.duration_min, rate_per_km: q.rate_per_km, total_ars: q.total_ars, payment_status: 'none', ...fields,
  };
}

// ───────── rutas ─────────
const routes = [
  ['GET', /^\/api\/config$/, () => ({
    businessName: db.settings.business_name, businessPhone: db.settings.business_phone, today: localParts(now()).date,
    slotStepMin: db.settings.slot_step_min, holdMin: db.settings.hold_min,
    paymentMethods: [{ id: 'mercadopago', label: 'Mercado Pago (tarjeta de débito, crédito o dinero en cuenta)' }],
    demo: { maps: true, payments: true, messaging: true, any: true }, appEnv: 'demo',
  })],
  ['GET', /^\/api\/calendar$/, (m, q) => {
    expireHolds();
    const [y, mo] = String(q.get('month')).split('-').map(Number);
    const first = `${y}-${String(mo).padStart(2, '0')}-01`;
    const ctx = ctxFor();
    const today = localParts(ctx.now).date;
    const days = [];
    for (let i = 0; i < daysInMonth(y, mo); i++) {
      const date = addDays(first, i);
      if (date < today) { days.push({ date, status: 'past', free: 0 }); continue; }
      const slots = slotsForDate(ctx, date);
      const free = slots.filter((s) => s.status === 'free').length;
      days.push({ date, free, status: free ? 'available' : slots.some((s) => s.status === 'busy') ? 'full' : 'closed' });
    }
    return { year: y, month: mo, today, lastDate: addDays(today, db.settings.horizon_days), days };
  }],
  ['GET', /^\/api\/slots$/, (m, q) => { expireHolds(); const date = q.get('date'); return { date, slots: slotsForDate(ctxFor(), date) }; }],
  ['GET', /^\/api\/places$/, async (m, q) => ({ suggestions: String(q.get('q')).trim().length < 3 ? [] : await maps.autocomplete(q.get('q')) })],
  ['POST', /^\/api\/quote$/, async (m, q, body) => {
    expireHolds();
    const quote = await createQuote(body);
    const f = fitFor(quote, body.date, body.time);
    delete f.f; delete f.start;
    return { quote: quoteView(quote), fit: f };
  }],
  ['POST', /^\/api\/bookings$/, (m, q, body) => {
    const name = String(body.name || '').trim();
    if (name.length < 2) throw new HttpError(400, 'name', 'Escribí tu nombre.', { field: 'name' });
    const phone = normalizeArPhone(body.phone);
    if (!phone) throw new HttpError(400, 'phone', 'Revisá el celular: escribí el código de área sin 0 y el número sin 15. Por ejemplo: 11 2345 6789.', { field: 'phone' });
    expireHolds();
    if (body.replace?.code) {
      const old = db.bookings.find((b) => b.code === body.replace.code && b.access_token === body.replace.token);
      if (old && old.status === 'hold' && ['none', 'rejected'].includes(old.payment_status)) old.status = 'cancelled';
    }
    const quote = db.quotes.get(body.quoteId);
    if (!quote) throw new HttpError(404, 'quote_missing', 'Volvé a calcular el viaje.');
    const f = fitFor(quote, body.date, body.time);
    if (!f.ok) throw new HttpError(409, 'not_available', f.message, { reason: f.reason, suggestions: f.suggestions });
    const b = insertBooking(makeBooking(quote, f.start, { source: 'web', status: 'hold', hold_expires_at: addMinutes(now(), db.settings.hold_min), passenger_name: name, passenger_phone: phone }));
    return { code: b.code, token: b.access_token, holdExpiresAt: b.hold_expires_at, checkoutUrl: openCheckout(b) };
  }],
  ['GET', /^\/api\/bookings\/(\w+)$/, (m, q) => { expireHolds(); return publicView(findBooking(m[1], q.get('t'))); }],
  ['POST', /^\/api\/bookings\/(\w+)\/retry$/, (m, q, body) => {
    expireHolds();
    const b = findBooking(m[1], body.t);
    if (['confirmed', 'conflict'].includes(b.status)) throw new HttpError(409, 'already_paid', 'Este viaje ya tiene un pago aprobado.');
    if (b.payment_status === 'pending') throw new HttpError(409, 'payment_pending', 'Todavía estamos verificando un pago de este viaje.');
    if (b.status !== 'hold') {
      const f = checkFit(ctxFor(b.id), b.start_at, b.duration_min, db.settings.margin_min);
      if (!f.ok) throw new HttpError(409, 'not_available', MSG[f.reason], { reason: f.reason, suggestions: suggestions(b.start_at, b.duration_min, db.settings.margin_min, b.id) });
    }
    Object.assign(b, { status: 'hold', hold_expires_at: addMinutes(now(), db.settings.hold_min), payment_status: 'none' });
    return { code: b.code, holdExpiresAt: b.hold_expires_at, checkoutUrl: openCheckout(b) };
  }],
  ['GET', /^\/api\/demo\/checkout\/(\w+)$/, (m) => {
    const c = db.checkouts.get(m[1]);
    if (!c) throw new HttpError(404, 'not_found', 'Pago inexistente');
    const b = db.bookings.find((x) => x.id === c.booking_id);
    return { id: c.id, amountLabel: formatArs(c.amount), code: b.code, returnUrl: `/reserva/${b.code}?t=${b.access_token}` };
  }],
  ['POST', /^\/api\/demo\/checkout\/(\w+)$/, (m, q, body) => {
    const c = db.checkouts.get(m[1]);
    if (!c) throw new HttpError(404, 'not_found', 'Pago inexistente');
    const status = { approve: 'approved', pending: 'in_process', reject: 'rejected' }[body.outcome];
    const p = { id: `demo_pay_${rid(6)}`, booking_id: c.booking_id, status, amount: c.amount, currency: 'ARS', created: now() };
    const results = [];
    for (let i = 0; i < Math.min(Math.max(Number(body.notifyTimes) || 1, 1), 3); i++) results.push(applyPayment(p));
    return { paymentId: p.id, results };
  }],
  ['POST', /^\/api\/demo\/bookings\/(\w+)\/settle$/, (m, q, body) => {
    const b = findBooking(m[1], body.t);
    const p = [...db.payments].reverse().find((x) => x.booking_id === b.id && x.status === 'in_process');
    if (!p) throw new HttpError(404, 'not_found', 'No hay un pago pendiente');
    p.status = body.outcome === 'reject' ? 'rejected' : 'approved';
    return { outcome: applyPayment(p) };
  }],
  ['POST', /^\/api\/chofer\/login$/, (m, q, body) => {
    if (body.password !== 'demo1234') throw new HttpError(401, 'bad_password', 'La contraseña no es correcta.');
    db.loggedIn = true; return { ok: true };
  }],
  ['POST', /^\/api\/chofer\/logout$/, () => { db.loggedIn = false; return { ok: true }; }],
  ['GET', /^\/api\/chofer\/me$/, () => ({ authenticated: db.loggedIn, demoPassword: true })],
  ['GET', /^\/api\/chofer\/hoy$/, () => {
    const today = localParts(now()).date;
    const next = db.bookings.filter((b) => b.status === 'confirmed' && b.start_at >= addMinutes(now(), -20)).sort((a, b) => a.start_at - b.start_at)[0];
    const review = db.bookings.filter((b) => b.review_reason && !b.resolved).length + db.payments.filter((p) => p.review_reason && !p.resolved).length;
    return { date: today, dateLabel: formatLongDate(now()), trips: agenda(today), next: next ? driverView(next) : null, reviewCount: review };
  }],
  ['GET', /^\/api\/chofer\/agenda$/, (m, q) => {
    const date = q.get('date');
    const from = localToDate(date, '00:00'); const to = addMinutes(from, 1440);
    return { date, dateLabel: formatLongDate(from), trips: agenda(date), blocks: db.blocks.filter((b) => b.start < to && from < b.end).map(blockView) };
  }],
  ['POST', /^\/api\/chofer\/cotizar$/, async (m, q, body) => ({ quote: quoteView(await createQuote(body)) })],
  ['POST', /^\/api\/chofer\/viajes$/, (m, q, b) => {
    if (!isValidDate(String(b.date)) || !isValidTime(String(b.time))) throw new HttpError(400, 'date', 'Indicá fecha y hora de salida.');
    const phone = normalizeArPhone(b.phone);
    if (String(b.name || '').trim().length < 2) throw new HttpError(400, 'name', 'Falta el nombre del pasajero.');
    if (!phone) throw new HttpError(400, 'phone', 'Revisá el celular (código de área sin 0 y número sin 15).');
    const quote = b.quoteId ? db.quotes.get(b.quoteId) : null;
    const dur = quote ? quote.duration_min : Number(b.durationMin);
    if (!Number.isInteger(dur) || dur < 5) throw new HttpError(400, 'duration', 'Indicá la duración estimada en minutos.');
    const base = quote || { origin_label: b.origin || 'Origen', dest_label: b.destination || 'Destino', duration_min: dur, distance_km: null, rate_per_km: null, total_ars: 0 };
    if (!base.origin_label || !base.dest_label) throw new HttpError(400, 'origin', 'Falta el origen o el destino.');
    const bk = makeBooking({ ...base, duration_min: dur, total_ars: Number(b.total) || base.total_ars }, localToDate(b.date, b.time), {
      source: 'driver', status: 'confirmed', payment_status: b.paymentStatus === 'paid_offline' ? 'paid_offline' : 'cash', passenger_name: b.name.trim(), passenger_phone: phone, notes: b.notes || null,
    });
    try { insertBooking(bk); } catch { throw new HttpError(409, 'busy', 'Ese horario se superpone con otro viaje de tu agenda (contando el margen entre viajes).'); }
    return driverView(bk);
  }],
  ['POST', /^\/api\/chofer\/viajes\/([\w-]+)\/cancelar$/, (m) => {
    const b = db.bookings.find((x) => x.id === m[1]);
    if (!b) throw new HttpError(404, 'not_found', 'No se encontró el viaje.');
    b.status = 'cancelled'; return driverView(b);
  }],
  ['GET', /^\/api\/chofer\/horarios$/, () => ({ hours: db.hours })],
  ['PUT', /^\/api\/chofer\/horarios$/, (m, q, body) => {
    for (const x of body.hours) if (timeToMinutes(x.end) <= timeToMinutes(x.start)) throw new HttpError(400, 'hours', 'La hora de fin tiene que ser posterior a la de inicio.');
    db.hours = body.hours.map((x) => ({ weekday: x.weekday, start: x.start, end: x.end })); return { hours: db.hours };
  }],
  ['GET', /^\/api\/chofer\/bloqueos$/, () => ({ blocks: db.blocks.filter((b) => b.end > now()).map(blockView) })],
  ['POST', /^\/api\/chofer\/bloqueos$/, (m, q, b) => {
    let start; let end;
    if (b.allDay) { start = localToDate(b.date, '00:00'); end = localToDate(addDays(b.dateTo && b.dateTo >= b.date ? b.dateTo : b.date, 1), '00:00'); }
    else {
      if (!isValidTime(String(b.start)) || !isValidTime(String(b.end)) || b.end <= b.start) throw new HttpError(400, 'time', 'Indicá hora de inicio y de fin (la de fin, posterior).');
      start = localToDate(b.date, b.start); end = localToDate(b.date, b.end);
    }
    const blk = { id: db.blockSeq++, start, end, reason: b.reason || null };
    db.blocks.push(blk);
    const overlapping = db.bookings.filter((x) => ['confirmed', 'hold'].includes(x.status) && x.start_at < end && start < x.occ_end).length;
    return { block: blockView(blk), overlappingTrips: overlapping };
  }],
  ['DELETE', /^\/api\/chofer\/bloqueos\/(\d+)$/, (m) => { db.blocks = db.blocks.filter((b) => b.id !== Number(m[1])); return { ok: true }; }],
  ['GET', /^\/api\/chofer\/ajustes$/, () => settingsView()],
  ['PUT', /^\/api\/chofer\/ajustes$/, (m, q, b) => {
    const s = db.settings;
    if (!(Number(b.ratePerKm) > 0)) throw new HttpError(400, 'invalid', 'Revisá el valor de "Tarifa por kilómetro".');
    if (b.driverPhone && !normalizeArPhone(b.driverPhone)) throw new HttpError(400, 'driverPhone', 'Revisá tu celular.');
    Object.assign(s, {
      business_name: b.businessName || s.business_name, business_phone: b.businessPhone || null,
      driver_phone: b.driverPhone ? normalizeArPhone(b.driverPhone) : null, rate_per_km: Number(b.ratePerKm), margin_min: Number(b.marginMin),
      slot_step_min: Number(b.slotStepMin), min_notice_min: Number(b.minNoticeMin), hold_min: Math.min(60, Math.max(5, Number(b.holdMin))), horizon_days: Number(b.horizonDays),
    });
    return settingsView();
  }],
  ['GET', /^\/api\/chofer\/revisar$/, () => ({
    bookings: db.bookings.filter((b) => b.review_reason && !b.resolved).map((b) => ({ ...driverView(b), dateLabel: formatLongDate(b.start_at) })),
    payments: db.payments.filter((p) => p.review_reason && !p.resolved).map((p) => {
      const b = db.bookings.find((x) => x.id === p.booking_id);
      return { id: p.id, providerPaymentId: p.id, status: p.status, amount: p.amount, reason: p.review_reason, code: b?.code, passengerName: b?.passenger_name, passengerPhone: b?.passenger_phone, passengerPhoneLabel: formatPhone(b?.passenger_phone) };
    }),
  })],
  ['POST', /^\/api\/chofer\/revisar\/reserva\/([\w-]+)\/resolver$/, (m) => { const b = db.bookings.find((x) => x.id === m[1]); if (b) b.resolved = true; return { ok: true }; }],
  ['POST', /^\/api\/chofer\/revisar\/pago\/([\w-]+)\/resolver$/, (m) => { const p = db.payments.find((x) => String(x.id) === m[1]); if (p) p.resolved = true; return { ok: true }; }],
  ['GET', /^\/api\/chofer\/mensajes$/, () => ({
    channel: 'demo',
    messages: db.notifications.map((n) => ({ id: n.id, code: n.code, recipient: n.recipient, kind: n.kind, status: n.status, attempts: n.attempts, toLabel: n.to_phone ? formatPhone(n.to_phone) : null, body: n.body, error: n.last_error })),
  })],
  ['POST', /^\/api\/chofer\/mensajes\/(\d+)\/reintentar$/, (m) => {
    const n = db.notifications.find((x) => x.id === Number(m[1]));
    if (!n || n.status !== 'failed') return { id: Number(m[1]), status: 'not_retryable' };
    sendOne(n); return { id: n.id, status: n.status };
  }],
];

/** Reemplaza a fetch() para las rutas /api/* de la vista previa. */
export async function mockFetch(path, opts = {}) {
  const url = new URL(path, 'https://preview.local');
  const method = (opts.method || 'GET').toUpperCase();
  const body = opts.body ? JSON.parse(opts.body) : {};
  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  for (const [mth, re, fn] of routes) {
    const m = url.pathname.match(re);
    if (!m || mth !== method) continue;
    if (url.pathname.startsWith('/api/chofer/') && !/login|logout|me$/.test(url.pathname) && !db.loggedIn) return json(401, { error: 'unauthorized', message: 'Ingresá con tu contraseña.' });
    try {
      await new Promise((r) => setTimeout(r, 120)); // como si viajara por la red
      return json(200, await fn(m, url.searchParams, body));
    } catch (err) {
      const status = err.status || 500;
      return json(status, { error: err.code || 'error', message: err.message, ...(err.field ? { field: err.field } : {}), ...(err.reason ? { reason: err.reason } : {}), ...(err.suggestions ? { suggestions: err.suggestions } : {}) });
    }
  }
  return json(404, { error: 'not_found', message: 'No encontrado' });
}

/** Viajes de ejemplo para que el panel del chofer no arranque vacío. */
export async function seed() {
  const today = localParts(now()).date;
  const nextWorkday = (from) => { let d = addDays(from, 1); while (!db.hours.some((h) => h.weekday === new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDays(d, 1); return d; };
  const d1 = nextWorkday(today);
  const d2 = nextWorkday(d1);
  const q1 = await createQuote({ originId: 'demo-4', destinationId: 'demo-6' });
  insertBooking(makeBooking(q1, localToDate(d1, '09:00'), { source: 'web', status: 'confirmed', payment_status: 'approved', passenger_name: 'María López', passenger_phone: '5491144556677' }));
  const q2 = await createQuote({ originId: 'demo-15', destinationId: 'demo-8' });
  insertBooking(makeBooking(q2, localToDate(d1, '14:00'), { source: 'driver', status: 'confirmed', payment_status: 'cash', passenger_name: 'Jorge Benítez', passenger_phone: '5491166778899', notes: 'Lleva una valija grande' }));
  const q3 = await createQuote({ originId: 'demo-2', destinationId: 'demo-9' });
  insertBooking(makeBooking(q3, localToDate(d2, '10:00'), { source: 'web', status: 'confirmed', payment_status: 'approved', passenger_name: 'Elena Ruiz', passenger_phone: '5491122334455' }));
  for (const b of db.bookings) if (b.payment_status === 'approved') enqueue(b, 'confirmed');
  dispatch();
}
