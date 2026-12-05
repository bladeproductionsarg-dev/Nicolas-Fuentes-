// Reservas: cotización, retención de la franja, pago, confirmación y avisos.
import crypto from 'node:crypto';
import { tx, EXCLUSION_VIOLATION } from './db.js';
import { getSettings } from './settings.js';
import { expireHolds } from './availability.js';
import { checkTrip, lockAgenda, routeAvailability, REASON_MESSAGES, suggestion, withBuffer } from './schedule.js';
import { resolveCrossings, loadRates, priceCrossings } from './tolls.js';
import { activeReports, roadHits } from './roads.js';
import { enqueueNotifications, dispatchPending } from './messaging/index.js';
import {
  now as clockNow, localToDate, localParts, addMinutes, formatLongDate, formatTime, formatArs,
} from './time.js';

import { AppError } from './errors.js';
import { parsePassengers, parsePlaylist, playlistService } from './extras.js';

export { AppError };

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  const bytes = crypto.randomBytes(6);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
const newToken = () => crypto.randomBytes(18).toString('base64url');

/** Celular argentino → formato internacional para WhatsApp (549 + código de área + número). */
export function normalizeArPhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('54')) {
    d = d.slice(2);
    if (d.startsWith('9')) d = d.slice(1);
  }
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 12) {
    for (const areaLen of [2, 3, 4]) {
      if (d.slice(areaLen, areaLen + 2) === '15') {
        d = d.slice(0, areaLen) + d.slice(areaLen + 2);
        break;
      }
    }
  }
  return d.length === 10 ? `549${d}` : null;
}

export function formatPhone(p) {
  if (!p) return '';
  const m = /^549(\d{2,4})(\d+)$/.exec(p);
  if (!m) return `+${p}`;
  const area = p.startsWith('54911') ? '11' : m[1];
  const rest = p.slice(3 + area.length);
  return `+54 9 ${area} ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
}

const round1 = (x) => Math.round(x * 10) / 10;

// ───────────────────────── Cotización ─────────────────────────

async function resolvePlaces(maps, originId, destinationId, sessionToken) {
  if (!originId) throw new AppError(400, 'origin_missing', 'Elegí la dirección de partida de la lista de sugerencias.', { field: 'origin' });
  if (!destinationId) throw new AppError(400, 'destination_missing', 'Elegí la dirección de destino de la lista de sugerencias.', { field: 'destination' });
  const [o, d] = await Promise.all([maps.resolve(originId, sessionToken), maps.resolve(destinationId, sessionToken)]);
  for (const [r, field, label] of [[o, 'origin', 'de partida'], [d, 'destination', 'de destino']]) {
    if (!r.ok && r.code === 'not_precise') throw new AppError(422, 'not_precise', `A la dirección ${label} le falta la altura (el número de la calle). Escribí calle y número, por ejemplo "San Martín 100", y elegila de la lista.`, { field });
    if (!r.ok) throw new AppError(422, 'not_found', `No encontramos la dirección ${label}. Revisá cómo está escrita y elegila de la lista.`, { field });
  }
  return [o.place, d.place];
}

const hasToll = (r) => r.booths?.length > 0 || r.tollsUnknown;
const isMotorway = (r) => r.motorway || hasToll(r);
// Un camino es una alternativa viable a otro si no tarda más de 50 % ni más de 15 minutos extra.
const viableVs = (alt, base) => alt.durationSeconds <= base.durationSeconds * 1.5 && alt.durationSeconds <= base.durationSeconds + 15 * 60;

/**
 * Caminos que se le ofrecen al pasajero:
 * - Se descarta un camino que pasa por tramos que Nicolás marcó en mal estado si hay otro viable, del mismo tipo
 *   (con o sin peaje), que pasa por menos tramos marcados.
 * - De los que quedan: el más rápido y, si hay, una alternativa razonable que se diferencie en el peaje.
 */
export function pickRoutes(all) {
  const ok = all.filter((r) => r.ok).sort((a, b) => a.durationSeconds - b.durationSeconds);
  if (!ok.length) return all.slice(0, 1);
  const pool = ok.filter((r) => !(r.hits?.length && ok.some((o) => o !== r && hasToll(o) === hasToll(r) && (o.hits?.length || 0) < r.hits.length && viableVs(o, r))));
  const [fastest] = pool;
  const alt = pool.slice(1).find((r) => hasToll(r) !== hasToll(fastest) && r.durationSeconds <= fastest.durationSeconds * 2);
  return alt ? [fastest, alt] : [fastest];
}

function routeLabel(r, others) {
  if (isMotorway(r)) return `Por autopista${r.motorwayName ? ` (${r.motorwayName})` : ''}`;
  // Si hay más de un camino sin autopista, se los distingue por la calle principal.
  if (others.some((o) => !isMotorway(o)) && r.mainRoad) return `Por ${r.mainRoad}`;
  return 'Por calles internas';
}

/**
 * Cotiza los caminos posibles. Cada opción es una cotización con su viaje, sus peajes, su total y los tramos
 * marcados que atraviesa. Con `all`, devuelve todos los caminos (para que el chofer los compare).
 */
export async function createRouteOptions({ db, maps }, { originId, destinationId, sessionToken }, { all: everyRoute = false } = {}) {
  const [o, d] = await resolvePlaces(maps, originId, destinationId, sessionToken);
  const settings = await getSettings(db);
  const routes = maps.routes ? await maps.routes(o, d) : [await maps.route(o, d)];
  const reports = await activeReports(db);
  for (const r of routes) if (r.ok) r.hits = roadHits(r.geometry || r.path, reports);
  const chosen = everyRoute ? routes.filter((r) => r.ok).sort((a, b) => a.durationSeconds - b.durationSeconds).slice(0, 3) : pickRoutes(routes);
  if (!chosen[0]?.ok) {
    const first = routes[0];
    if (first?.code === 'same_place') throw new AppError(422, 'same_place', 'La dirección de partida y la de destino son la misma. Corregí una de las dos.', { field: 'destination' });
    throw new AppError(422, 'no_route', 'No pudimos calcular un recorrido en auto entre esas dos direcciones. Revisá que las dos sean correctas.', { field: 'destination' });
  }
  const group = crypto.randomUUID();
  const rate = Number(settings.rate_per_km);
  const options = [];
  for (const route of chosen) {
    const crossings = await resolveCrossings(db, route.booths || []);
    const price = priceCrossings(crossings, await loadRates(db, crossings.map((c) => c.plazaId)));
    const pending = price.pending || Boolean(route.tollsUnknown);
    const km = round1(route.distanceMeters / 1000);
    // Duración en minutos (no se redondea a la grilla): lo que da el mapa más el colchón por contratiempos.
    const driveMin = Math.max(1, Math.ceil(route.durationSeconds / 60));
    const durationMin = withBuffer(settings, driveMin, { test: route.test });
    const trip = Math.round(km * rate);
    const { rows } = await db.query(
      `INSERT INTO quotes (origin_label, origin_lat, origin_lng, dest_label, dest_lat, dest_lng, distance_km, duration_min, rate_per_km,
                           total_ars, maps_provider, expires_at, drive_min, route_label, route_group, trip_ars, tolls, toll_pending, road_hits)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [o.label, o.lat, o.lng, d.label, d.lat, d.lng, km, durationMin, rate, trip + (pending ? 0 : price.total), maps.name,
        addMinutes(clockNow(), 45), driveMin, routeLabel(route, chosen.filter((x) => x !== route)), group, trip,
        JSON.stringify(crossings.map((c) => ({ ...c, unknown: false })).concat(route.tollsUnknown && !crossings.length ? [{ plazaId: null, name: 'Peaje de autopista', direction: 'ambos', unknown: true }] : [])),
        pending, JSON.stringify(route.hits || [])],
    );
    // El trazado del recorrido no se guarda: solo se usa para dibujarlo en el mapa.
    options.push({ ...rows[0], path: route.path || null, price });
  }
  return options;
}

/** Cotización del camino más rápido (para el panel del chofer y los ejemplos). */
export async function createQuote(deps, input) {
  return (await createRouteOptions(deps, input))[0];
}

/** Importe final de una cotización a la hora de búsqueda elegida (los peajes pueden tener franja horaria). */
export async function priceQuoteAt(db, q, time = null) {
  const tolls = (q.tolls || []).filter((t) => !t.unknown);
  const unknown = (q.tolls || []).some((t) => t.unknown);
  const price = priceCrossings(tolls, await loadRates(db, tolls.map((t) => t.plazaId)), time);
  const trip = Number(q.trip_ars ?? q.total_ars);
  const pending = price.pending || unknown;
  return {
    trip,
    toll: price.total,
    total: pending ? null : trip + price.total,
    pending,
    varies: price.varies,
    items: price.items.concat(unknown ? [{ plazaId: null, name: 'Peaje de autopista', direction: 'ambos', amount: null }] : []),
  };
}

export function quoteView(q, settings, price = null) {
  const p = price || q.price || null;
  return {
    id: q.id,
    routeLabel: q.route_label || null,
    trip: Number(q.trip_ars ?? q.total_ars),
    tripLabel: formatArs(q.trip_ars ?? q.total_ars),
    tolls: p ? p.items.map((i) => ({ name: i.name, amount: i.amount, amountLabel: i.amount === null ? 'Peaje a confirmar' : formatArs(i.amount), direction: i.direction })) : [],
    toll: p ? p.total : 0,
    tollPending: Boolean(q.toll_pending),
    tollVaries: Boolean(p?.varies),
    origin: q.origin_label,
    destination: q.dest_label,
    distanceKm: Number(q.distance_km),
    durationMin: q.duration_min,
    driveMin: q.drive_min ?? q.duration_min,
    ratePerKm: Number(q.rate_per_km),
    total: Number(q.total_ars),
    totalLabel: formatArs(q.total_ars),
    rateLabel: formatArs(q.rate_per_km),
    marginMin: settings.margin_min,
    originPoint: [q.origin_lat, q.origin_lng],
    destinationPoint: [q.dest_lat, q.dest_lng],
    path: q.path || null,
  };
}

const FIT_MESSAGES = REASON_MESSAGES;

/** Sugerencias para el mismo recorrido: otros horarios de ese día o el próximo día compatible. */
async function alternativesFor(deps, quote, date, { excludeBookingId = null } = {}) {
  const av = await routeAvailability(deps, quote, date, { excludeBookingId });
  const list = av.slots.slice(0, 6).map((x) => suggestion(date, x.time));
  if (!list.length && av.next) list.push(av.next);
  return list;
}

/** Comprueba si el viaje cotizado entra a la hora elegida y, si no, ofrece alternativas (mismo recorrido). */
export async function checkQuoteFit(deps, quote, date, time, { excludeBookingId = null } = {}) {
  const ev = await checkTrip(deps, deps.db, quote, localToDate(date, time), { excludeBookingId });
  if (ev.ok) return { ok: true, arrival: formatTime(ev.dropoff) };
  return { ok: false, reason: ev.reason, message: FIT_MESSAGES[ev.reason], suggestions: await alternativesFor(deps, quote, date, { excludeBookingId }) };
}

export function suggestionView({ date, time }) {
  return suggestion(date, time);
}
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ───────────────────────── Retención y pago ─────────────────────────

async function loadQuote(c, quoteId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(quoteId || ''))) throw new AppError(400, 'quote_missing', 'Falta calcular el viaje.');
  const { rows } = await c.query('SELECT * FROM quotes WHERE id = $1', [quoteId]);
  if (!rows.length) throw new AppError(404, 'quote_missing', 'No encontramos la cotización. Volvé a calcular el viaje.');
  if (rows[0].expires_at <= clockNow()) throw new AppError(410, 'quote_expired', 'Pasó mucho tiempo desde que calculamos el precio. Tocá "Calcular" de nuevo.');
  return rows[0];
}

/**
 * Crea la reserva retenida (hold) y abre el pago.
 * Se vuelve a verificar la disponibilidad justo antes de abrir el pago; la base de datos
 * rechaza cualquier superposición aunque dos personas lleguen al mismo tiempo.
 */
export async function createBookingAndCheckout(deps, input) {
  const { db, payments, cfg } = deps;
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new AppError(400, 'name', 'Escribí tu nombre.', { field: 'name' });
  const phone = normalizeArPhone(input.phone);
  if (!phone) throw new AppError(400, 'phone', 'Revisá el celular: escribí el código de área sin 0 y el número sin 15. Por ejemplo: 11 2345 6789.', { field: 'phone' });
  if (!cfg.paymentMethods.includes('mercadopago')) throw new AppError(400, 'payment_method', 'Ese medio de pago no está habilitado.');
  const passengers = parsePassengers(input.passengers, (await getSettings(db)).max_passengers);
  const playlist = parsePlaylist(input.playlist);

  let booking;
  try {
    booking = await tx(db, async (c) => {
      // Un solo vehículo: las reservas se revalidan de a una, para que dos pasajeros no puedan
      // retener viajes incompatibles aunque hayan elegido horas distintas.
      await lockAgenda(c);
      await expireHolds(c);
      if (input.replace?.code && input.replace?.token) {
        await c.query(
          `UPDATE bookings SET status = 'cancelled'
            WHERE code = $1 AND access_token = $2 AND status = 'hold' AND payment_status IN ('none', 'rejected')`,
          [input.replace.code, input.replace.token],
        );
      }
      const quote = await loadQuote(c, input.quoteId);
      const settings = await getSettings(c);
      const start = localToDate(input.date, input.time);
      const fit = await checkTrip(deps, c, quote, start);
      if (!fit.ok) throw new AppError(409, 'not_available', FIT_MESSAGES[fit.reason], { reason: fit.reason, start, quote, settings });
      fit.end = fit.dropoff;
      fit.occEnd = addMinutes(fit.dropoff, settings.margin_min);
      // Importe final a la hora elegida: viaje + peajes del camino elegido. Sin un importe definido no se cobra.
      const price = await priceQuoteAt(c, quote, input.time);
      if (price.pending) throw new AppError(409, 'toll_pending', 'Este camino tiene un peaje a confirmar. Elegí el camino sin peaje o consultá al chofer.');
      const holdUntil = addMinutes(clockNow(), settings.hold_min);
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await c.query('SAVEPOINT ins');
          const { rows } = await c.query(
            `INSERT INTO bookings (code, access_token, source, status, start_at, end_at, occupied, hold_expires_at,
                                   passenger_name, passenger_phone, origin_label, origin_lat, origin_lng, dest_label, dest_lat, dest_lng,
                                   distance_km, duration_min, rate_per_km, total_ars, margin_min, quote_id,
                                   route_label, trip_ars, toll_ars, tolls, road_hits, passengers, playlist_url)
             VALUES ($1,$2,'web','hold',$3,$4,tstzrange($3,$5),$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
             RETURNING *`,
            [newCode(), newToken(), start, fit.end, fit.occEnd, holdUntil, name, phone,
              quote.origin_label, quote.origin_lat, quote.origin_lng, quote.dest_label, quote.dest_lat, quote.dest_lng,
              quote.distance_km, quote.duration_min, quote.rate_per_km, price.total, settings.margin_min, quote.id,
              quote.route_label, price.trip, price.toll, JSON.stringify(price.items), JSON.stringify(quote.road_hits || []),
              passengers, playlist],
          );
          return rows[0];
        } catch (err) {
          await c.query('ROLLBACK TO SAVEPOINT ins');
          if (err.code === '23505') continue; // código repetido: se genera otro
          if (err.code === EXCLUSION_VIOLATION) throw new AppError(409, 'not_available', FIT_MESSAGES.busy, { reason: 'busy', start, quote, settings });
          throw err;
        }
      }
      throw new Error('No se pudo generar un código de reserva');
    });
  } catch (err) {
    if (err.code === 'not_available') {
      err.suggestions = await alternativesFor(deps, err.quote, input.date).catch(() => []);
      delete err.start; delete err.quote; delete err.settings;
    }
    throw err;
  }

  const checkout = await openCheckout(deps, booking);
  return { booking, checkout };
}

async function openCheckout({ db, payments, cfg }, booking) {
  const settings = await getSettings(db);
  const returnUrl = `${cfg.publicUrl}/reserva/${booking.code}?t=${booking.access_token}`;
  let chk;
  let provider;
  try {
    provider = await payments.active();
    chk = await provider.createCheckout(booking, {
      returnUrl,
      title: `Viaje ${formatLongDate(booking.start_at)} ${formatTime(booking.start_at)} h · ${settings.business_name}`,
    });
  } catch (err) {
    // Si no se pudo abrir el pago, se libera la franja enseguida.
    await db.query(`UPDATE bookings SET status = 'cancelled' WHERE id = $1 AND status = 'hold' AND payment_status = 'none'`, [booking.id]);
    throw new AppError(502, 'payment_unavailable', 'No pudimos abrir el pago en este momento. Probá de nuevo en unos minutos.');
  }
  await db.query(
    'INSERT INTO checkouts (id, booking_id, provider, redirect_url, amount) VALUES ($1,$2,$3,$4,$5)',
    [chk.id, booking.id, provider.name, chk.redirectUrl, booking.total_ars],
  );
  return { id: chk.id, redirectUrl: chk.redirectUrl };
}

/** Reintentar el pago sin volver a cargar todo: renueva la retención si la franja sigue libre. */
export async function retryPayment(deps, code, token) {
  const { db } = deps;
  const booking = await tx(db, async (c) => {
    await lockAgenda(c);
    await expireHolds(c);
    const b = await findBooking(c, code, token, { forUpdate: true });
    if (b.status === 'confirmed' || b.status === 'conflict') throw new AppError(409, 'already_paid', 'Este viaje ya tiene un pago aprobado.');
    if (b.payment_status === 'pending') throw new AppError(409, 'payment_pending', 'Todavía estamos verificando un pago de este viaje. Esperá unos minutos antes de pagar de nuevo.');
    const settings = await getSettings(c);
    const holdUntil = addMinutes(clockNow(), settings.hold_min);
    if (b.status === 'hold') {
      const { rows } = await c.query(`UPDATE bookings SET hold_expires_at = $2 WHERE id = $1 RETURNING *`, [b.id, holdUntil]);
      return rows[0];
    }
    // Vencida o cancelada: se intenta retener de nuevo la misma franja.
    const fit = await checkTrip(deps, c, b, b.start_at, { excludeBookingId: b.id });
    if (!fit.ok) throw new AppError(409, 'not_available', FIT_MESSAGES[fit.reason], { reason: fit.reason, booking: b });
    try {
      await c.query('SAVEPOINT rehold');
      const { rows } = await c.query(
        `UPDATE bookings SET status = 'hold', hold_expires_at = $2, payment_status = 'none' WHERE id = $1 RETURNING *`,
        [b.id, holdUntil],
      );
      return rows[0];
    } catch (err) {
      await c.query('ROLLBACK TO SAVEPOINT rehold');
      if (err.code === EXCLUSION_VIOLATION) throw new AppError(409, 'not_available', FIT_MESSAGES.busy, { reason: 'busy', booking: b });
      throw err;
    }
  }).catch(async (err) => {
    if (err.code === 'not_available' && err.booking) {
      err.suggestions = await alternativesFor(deps, err.booking, localParts(err.booking.start_at).date, { excludeBookingId: err.booking.id }).catch(() => []);
      delete err.booking;
    }
    throw err;
  });
  const checkout = await openCheckout(deps, booking);
  return { booking, checkout };
}

export async function findBooking(c, code, token, { forUpdate = false } = {}) {
  const { rows } = await c.query(
    `SELECT * FROM bookings WHERE code = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [String(code || '').toUpperCase()],
  );
  const b = rows[0];
  const ok = b && token && b.access_token.length === String(token).length
    && crypto.timingSafeEqual(Buffer.from(b.access_token), Buffer.from(String(token)));
  if (!ok) throw new AppError(404, 'not_found', 'No encontramos esa reserva. Revisá el enlace.');
  return b;
}

// ───────────────────────── Procesamiento de pagos ─────────────────────────

const PENDING = new Set(['pending', 'in_process', 'authorized', 'in_mediation']);
const FAILED = new Set(['rejected', 'cancelled']);
const REVERSED = new Set(['refunded', 'charged_back']);

/**
 * Aplica el estado real de un pago (consultado al proveedor) a su reserva.
 * Es idempotente: procesar dos veces el mismo pago no cambia nada ni genera avisos nuevos.
 */
export async function applyPayment(deps, info, providerName = 'mercadopago') {
  const { db, messenger, cfg } = deps;
  const result = await tx(db, async (c) => {
    const ref = String(info.externalReference || '');
    const { rows: [b] } = /^[0-9a-f-]{36}$/i.test(ref)
      ? await c.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [ref])
      : { rows: [] };

    const { rows: [prev] } = await c.query(
      'SELECT * FROM payments WHERE provider = $1 AND provider_payment_id = $2 FOR UPDATE',
      [providerName, info.id],
    );
    let payRow;
    if (prev) {
      ({ rows: [payRow] } = await c.query(
        `UPDATE payments SET status = $2, status_detail = $3, amount = $4, currency = $5, raw = $6, updated_at = now() WHERE id = $1 RETURNING *`,
        [prev.id, info.status, info.statusDetail, info.amount, info.currency, info.raw],
      ));
    } else {
      ({ rows: [payRow] } = await c.query(
        `INSERT INTO payments (booking_id, provider, provider_payment_id, status, status_detail, amount, currency, raw)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [b?.id ?? null, providerName, info.id, info.status, info.statusDetail, info.amount, info.currency, info.raw],
      ));
    }
    const flagPayment = (reason) => c.query('UPDATE payments SET review_reason = COALESCE(review_reason, $2) WHERE id = $1', [payRow.id, reason]);

    if (!b) {
      await flagPayment('Pago sin reserva asociada');
      return { outcome: 'unknown_booking' };
    }

    if (info.status === 'approved') {
      const amountOk = Math.abs(Number(info.amount) - Number(b.total_ars)) < 0.01 && info.currency === 'ARS';
      if (!amountOk) {
        await flagPayment(`Importe o moneda no coinciden (recibido ${info.amount} ${info.currency}, esperado ${b.total_ars} ARS)`);
        return { outcome: 'amount_mismatch', bookingId: b.id };
      }
      if (b.status === 'confirmed' || b.status === 'conflict') {
        if (b.paid_payment_id && b.paid_payment_id !== info.id) {
          await flagPayment('Pago duplicado: el viaje ya estaba pagado con otro cobro (revisar devolución)');
          return { outcome: 'duplicate_payment', bookingId: b.id };
        }
        return { outcome: b.status === 'confirmed' ? 'already_confirmed' : 'already_conflict', bookingId: b.id };
      }

      // hold (vigente o vencido), expired o cancelled: se vuelve a verificar la agenda antes de confirmar.
      await expireHoldsExcept(c, b.id);
      const { rows: blk } = await c.query('SELECT 1 FROM blocks WHERE period && $1::tstzrange LIMIT 1', [b.occupied]);
      let confirmed = false;
      if (!blk.length) {
        try {
          await c.query('SAVEPOINT confirm');
          await c.query(
            `UPDATE bookings SET status = 'confirmed', payment_status = 'approved', hold_expires_at = NULL,
                    confirmed_at = $2, paid_payment_id = $3 WHERE id = $1`,
            [b.id, clockNow(), info.id],
          );
          confirmed = true;
        } catch (err) {
          await c.query('ROLLBACK TO SAVEPOINT confirm');
          if (err.code !== EXCLUSION_VIOLATION) throw err;
        }
      }
      const { rows: [fresh] } = await c.query('SELECT * FROM bookings WHERE id = $1', [b.id]);
      if (confirmed) {
        await enqueueNotifications(c, fresh, 'confirmed', deps.messenger.name);
        return { outcome: 'confirmed', bookingId: b.id };
      }
      // Pago aprobado tarde y la franja ya la ocupó otra persona: se registra para resolver.
      const { rows: [conf] } = await c.query(
        `UPDATE bookings SET status = 'conflict', payment_status = 'approved', paid_payment_id = $2, hold_expires_at = NULL,
                review_reason = 'Pago aprobado cuando el horario ya estaba ocupado: coordinar otro horario o devolver el dinero'
          WHERE id = $1 RETURNING *`,
        [b.id, info.id],
      );
      await flagPayment('Horario ocupado al acreditarse el pago');
      await enqueueNotifications(c, conf, 'conflict', deps.messenger.name);
      return { outcome: 'conflict', bookingId: b.id };
    }

    if (PENDING.has(info.status)) {
      if (b.status === 'hold' || b.status === 'expired') {
        if (b.payment_status !== 'approved') await c.query(`UPDATE bookings SET payment_status = 'pending' WHERE id = $1`, [b.id]);
      }
      return { outcome: 'pending', bookingId: b.id };
    }
    if (FAILED.has(info.status)) {
      if ((b.status === 'hold' || b.status === 'expired') && b.payment_status !== 'approved') {
        await c.query(`UPDATE bookings SET payment_status = 'rejected' WHERE id = $1`, [b.id]);
      }
      return { outcome: 'rejected', bookingId: b.id };
    }
    if (REVERSED.has(info.status) && b.paid_payment_id === info.id) {
      await c.query(`UPDATE bookings SET payment_status = 'refunded', review_reason = COALESCE(review_reason, 'El pago fue devuelto o desconocido') WHERE id = $1`, [b.id]);
      return { outcome: 'refunded', bookingId: b.id };
    }
    return { outcome: 'ignored', bookingId: b.id };
  });

  if (result.bookingId) await dispatchPending(db, messenger, cfg, { bookingId: result.bookingId });
  return result;
}

async function expireHoldsExcept(c, bookingId) {
  await c.query(
    `UPDATE bookings SET status = 'expired' WHERE status = 'hold' AND hold_expires_at <= $1 AND id <> $2`,
    [clockNow(), bookingId],
  );
}

/** Consulta el pago al proveedor y lo aplica (usado por el webhook). */
export async function processPaymentId(deps, paymentId, providerName = 'mercadopago') {
  const provider = deps.payments.get(providerName);
  const info = await provider.getPayment(paymentId);
  return applyPayment(deps, info, provider.name);
}

/** Si se perdió una notificación, al consultar el estado se busca el pago en el proveedor (máx. cada 10 s). */
export async function reconcile(deps, booking) {
  if (!['hold', 'expired'].includes(booking.status) || booking.payment_status === 'approved') return false;
  const { rows } = await deps.db.query(
    `UPDATE bookings SET last_reconciled_at = $2
      WHERE id = $1 AND (last_reconciled_at IS NULL OR last_reconciled_at < $2::timestamptz - interval '10 seconds')
        AND EXISTS (SELECT 1 FROM checkouts WHERE booking_id = $1)
      RETURNING id`,
    [booking.id, clockNow()],
  );
  if (!rows.length) return false;
  try {
    const { rows: [chk] } = await deps.db.query('SELECT provider FROM checkouts WHERE booking_id = $1 ORDER BY created_at DESC LIMIT 1', [booking.id]);
    const provider = deps.payments.get(chk?.provider);
    const list = await provider.searchByReference(booking.id);
    for (const p of list.reverse()) await applyPayment(deps, p, provider.name);
    return list.length > 0;
  } catch (err) {
    console.warn('No se pudo consultar el pago:', err.message);
    return false;
  }
}

// ───────────────────────── Vistas ─────────────────────────

export async function bookingPublicView(deps, b) {
  const settings = await getSettings(deps.db);
  const expired = b.status === 'hold' && b.hold_expires_at <= clockNow();
  const status = expired ? 'expired' : b.status;
  const { rows: [chk] } = await deps.db.query('SELECT id, redirect_url, provider FROM checkouts WHERE booking_id = $1 ORDER BY created_at DESC LIMIT 1', [b.id]);
  return {
    code: b.code,
    status,
    paymentStatus: b.payment_status,
    date: localParts(b.start_at).date,
    time: formatTime(b.start_at),
    dateLabel: capitalize(formatLongDate(b.start_at)),
    arrival: formatTime(b.end_at),
    origin: b.origin_label,
    destination: b.dest_label,
    destLat: b.dest_lat,
    destLng: b.dest_lng,
    distanceKm: b.distance_km === null ? null : Number(b.distance_km),
    durationMin: b.duration_min,
    rateLabel: b.rate_per_km === null ? null : formatArs(b.rate_per_km),
    routeLabel: b.route_label,
    tripLabel: formatArs(b.trip_ars ?? b.total_ars),
    tollLabel: Number(b.toll_ars) ? formatArs(b.toll_ars) : null,
    total: Number(b.total_ars),
    totalLabel: formatArs(b.total_ars),
    passengerName: b.passenger_name,
    passengerPhoneLabel: formatPhone(b.passenger_phone),
    passengers: b.passengers,
    playlistUrl: b.playlist_url,
    playlistService: b.playlist_url ? playlistService(b.playlist_url) : null,
    demoPayment: chk?.provider === 'demo',
    holdExpiresAt: status === 'hold' ? b.hold_expires_at : null,
    holdExpiresLabel: status === 'hold' ? formatTime(b.hold_expires_at) : null,
    checkoutUrl: status === 'hold' && chk ? chk.redirect_url : null,
    checkoutId: chk?.id ?? null,
    businessName: settings.business_name,
    businessPhone: settings.business_phone,
  };
}

// ───────────────────────── Chofer ─────────────────────────

export function driverBookingView(b) {
  return {
    id: b.id,
    code: b.code,
    source: b.source,
    status: b.status,
    paymentStatus: b.payment_status,
    date: localParts(b.start_at).date,
    time: formatTime(b.start_at),
    arrival: formatTime(b.end_at),
    startAt: b.start_at,
    passengerName: b.passenger_name,
    passengerPhone: b.passenger_phone,
    passengerPhoneLabel: formatPhone(b.passenger_phone),
    passengers: b.passengers,
    playlistUrl: b.playlist_url,
    playlistService: b.playlist_url ? playlistService(b.playlist_url) : null,
    origin: b.origin_label,
    originLat: b.origin_lat,
    originLng: b.origin_lng,
    destination: b.dest_label,
    distanceKm: b.distance_km === null ? null : Number(b.distance_km),
    durationMin: b.duration_min,
    total: Number(b.total_ars),
    totalLabel: formatArs(b.total_ars),
    routeLabel: b.route_label,
    tripLabel: b.trip_ars === null || b.trip_ars === undefined ? null : formatArs(b.trip_ars),
    tollLabel: Number(b.toll_ars) ? formatArs(b.toll_ars) : null,
    tolls: (b.tolls || []).map((t) => ({ name: t.name, amountLabel: t.amount === null ? 'a confirmar' : formatArs(t.amount) })),
    tollFree: b.route_label ? !(b.tolls || []).length : null,
    destLat: b.dest_lat,
    destLng: b.dest_lng,
    roadHits: b.road_hits || [],
    holdExpiresLabel: b.status === 'hold' ? formatTime(b.hold_expires_at) : null,
    notes: b.notes,
    reviewReason: b.review_reason,
    resolvedAt: b.resolved_at,
  };
}

export async function agendaForDate(db, dateStr) {
  const from = localToDate(dateStr, '00:00');
  const to = addMinutes(from, 1440);
  await expireHolds(db);
  const { rows } = await db.query(
    `SELECT * FROM bookings
      WHERE start_at >= $1 AND start_at < $2 AND status IN ('hold', 'confirmed', 'conflict')
      ORDER BY start_at`,
    [from, to],
  );
  return rows.map(driverBookingView);
}

/** Viaje acordado por teléfono: ocupa disponibilidad igual que uno web. */
export async function createDriverTrip({ db }, input) {
  const name = String(input.name || '').trim();
  if (name.length < 2) throw new AppError(400, 'name', 'Falta el nombre del pasajero.', { field: 'name' });
  const phone = normalizeArPhone(input.phone);
  if (!phone) throw new AppError(400, 'phone', 'Revisá el celular (código de área sin 0 y número sin 15).', { field: 'phone' });
  const start = localToDate(input.date, input.time);
  const settings = await getSettings(db);
  const passengers = parsePassengers(input.passengers, settings.max_passengers, { required: false });
  const playlist = parsePlaylist(input.playlist);
  let quote = null;
  if (input.quoteId) {
    const { rows } = await db.query('SELECT * FROM quotes WHERE id = $1', [input.quoteId]);
    quote = rows[0] || null;
  }
  const durationMin = quote ? quote.duration_min : Number(input.durationMin);
  if (!Number.isInteger(durationMin) || durationMin < 5 || durationMin > 24 * 60) throw new AppError(400, 'duration', 'Indicá la duración estimada en minutos.', { field: 'durationMin' });
  const origin = quote ? quote.origin_label : String(input.origin || '').trim();
  const dest = quote ? quote.dest_label : String(input.destination || '').trim();
  if (!origin) throw new AppError(400, 'origin', 'Falta el origen.', { field: 'origin' });
  if (!dest) throw new AppError(400, 'destination', 'Falta el destino.', { field: 'destination' });
  const total = input.total !== undefined && input.total !== '' && input.total !== null ? Number(input.total) : quote ? Number(quote.total_ars) : NaN;
  if (!Number.isFinite(total) || total < 0) throw new AppError(400, 'total', 'Indicá el importe.', { field: 'total' });
  const payment = ['cash', 'paid_offline'].includes(input.paymentStatus) ? input.paymentStatus : 'cash';
  const end = addMinutes(start, durationMin);
  const occEnd = addMinutes(end, settings.margin_min);
  const driverPrice = quote ? await priceQuoteAt(db, quote, input.time) : null;

  const { rows: blk } = await db.query('SELECT reason FROM blocks WHERE period && tstzrange($1, $2) LIMIT 1', [start, occEnd]);
  if (blk.length && !input.ignoreBlocks) throw new AppError(409, 'blocked', 'Ese horario está bloqueado en tu agenda. Quitá el bloqueo primero.');

  return tx(db, async (c) => {
    await lockAgenda(c);
    await expireHolds(c);
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await c.query('SAVEPOINT ins');
        const { rows } = await c.query(
          `INSERT INTO bookings (code, access_token, source, status, payment_status, start_at, end_at, occupied,
                                 passenger_name, passenger_phone, origin_label, origin_lat, origin_lng, dest_label, dest_lat, dest_lng,
                                 distance_km, duration_min, rate_per_km, total_ars, margin_min, quote_id, notes, confirmed_at,
                                 route_label, trip_ars, toll_ars, tolls, road_hits, passengers, playlist_url)
           VALUES ($1,$2,'driver','confirmed',$3,$4,$5,tstzrange($4,$6),$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)
           RETURNING *`,
          [newCode(), newToken(), payment, start, end, occEnd, name, phone,
            origin, quote?.origin_lat ?? null, quote?.origin_lng ?? null, dest, quote?.dest_lat ?? null, quote?.dest_lng ?? null,
            quote?.distance_km ?? null, durationMin, quote?.rate_per_km ?? null, total, settings.margin_min, quote?.id ?? null,
            String(input.notes || '').slice(0, 500) || null, clockNow(),
            quote?.route_label ?? null, driverPrice?.trip ?? null, driverPrice?.toll ?? 0, JSON.stringify(driverPrice?.items ?? []), JSON.stringify(quote?.road_hits ?? []),
            passengers, playlist],
        );
        return driverBookingView(rows[0]);
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT ins');
        if (err.code === '23505') continue;
        if (err.code === EXCLUSION_VIOLATION) throw new AppError(409, 'busy', 'Ese horario se superpone con otro viaje de tu agenda (contando el margen entre viajes).');
        throw err;
      }
    }
    throw new Error('No se pudo generar el código');
  });
}

export async function cancelBooking(db, id) {
  const { rows } = await db.query(
    `UPDATE bookings SET status = 'cancelled', hold_expires_at = NULL WHERE id = $1 AND status IN ('hold', 'confirmed', 'conflict') RETURNING *`,
    [id],
  );
  if (!rows.length) throw new AppError(404, 'not_found', 'No se encontró el viaje.');
  return driverBookingView(rows[0]);
}

export { formatArs };
