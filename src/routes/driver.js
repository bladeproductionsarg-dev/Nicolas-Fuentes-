// API privada del panel del chofer.
import express from 'express';
import { tx } from '../db.js';
import { getSettings, getWeeklyHours, updateSettings } from '../settings.js';
import {
  AppError, agendaForDate, createDriverTrip, cancelBooking, createQuote, createRouteOptions, quoteView, formatArs, driverBookingView, formatPhone, normalizeArPhone,
} from '../bookings.js';
import { retryNotification } from '../messaging/index.js';
import { KIND_LABELS } from '../roads.js';
import { expireHolds } from '../availability.js';
import {
  now, localParts, localToDate, addDays, addMinutes, isValidDate, isValidTime, formatTime, formatLongDate, timeToMinutes,
} from '../time.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function driverRoutes(deps, auth) {
  const { db, cfg, messenger, maps } = deps;
  const r = express.Router();

  r.post('/api/chofer/login', wrap(async (req, res) => {
    const result = auth.checkPassword(req, String(req.body?.password || ''));
    if (result.locked) throw new AppError(429, 'locked', 'Demasiados intentos. Esperá 15 minutos.');
    if (!result.ok) throw new AppError(401, 'bad_password', 'La contraseña no es correcta.');
    auth.issue(res);
    res.json({ ok: true });
  }));

  r.post('/api/chofer/logout', (req, res) => {
    auth.clear(res);
    res.json({ ok: true });
  });

  r.get('/api/chofer/me', (req, res) => res.json({ authenticated: auth.isAuthenticated(req), demoPassword: cfg.appEnv !== 'production' && cfg.driverPassword === 'demo1234' }));

  r.use('/api/chofer', auth.requireDriver);

  // ── Cuenta de Mercado Pago del cliente (OAuth) ──
  const mpStatus = async () => ({
    ...(await deps.mpAccount.status()),
    simulated: await deps.payments.simulated(),
    canSimulate: cfg.appEnv !== 'production',
  });
  r.get('/api/chofer/mercadopago', wrap(async (req, res) => {
    res.json(await mpStatus());
  }));
  // Pago simulado para mostrar la página sin cobrar (no disponible en producción).
  r.post('/api/chofer/pagos-simulados', wrap(async (req, res) => {
    if (cfg.appEnv === 'production') return res.status(400).json({ error: 'not_allowed', message: 'En producción siempre se cobra con Mercado Pago.' });
    await db.query('UPDATE settings SET simulated_payments = $1 WHERE id = 1', [req.body?.on === true]);
    res.json(await mpStatus());
  }));
  // Navegación (no fetch): lleva al cliente a Mercado Pago para que autorice.
  r.get('/api/chofer/mercadopago/conectar', wrap(async (req, res) => {
    res.redirect(await deps.mpAccount.authorizationUrl());
  }));
  r.post('/api/chofer/mercadopago/desconectar', wrap(async (req, res) => {
    await deps.mpAccount.disconnect();
    res.json(await mpStatus());
  }));

  // ── Notificaciones web al celular del chofer ──
  r.get('/api/chofer/push', wrap(async (req, res) => {
    res.json({ publicKey: await deps.push.publicKey(), devices: await deps.push.count() });
  }));
  r.post('/api/chofer/push/suscribir', wrap(async (req, res) => {
    await deps.push.subscribe(req.body?.subscription, req.body?.device);
    res.json({ ok: true, devices: await deps.push.count() });
  }));
  r.post('/api/chofer/push/baja', wrap(async (req, res) => {
    await deps.push.unsubscribe(req.body?.endpoint);
    res.json({ ok: true, devices: await deps.push.count() });
  }));
  r.post('/api/chofer/push/prueba', wrap(async (req, res) => {
    const r2 = await deps.push.notifyAll({ title: 'Avisos activados', body: 'Así te va a llegar cada reserva nueva.', tag: 'prueba', url: '/chofer' });
    res.json(r2);
  }));

  r.get('/api/chofer/hoy', wrap(async (req, res) => {
    const today = localParts(now()).date;
    const trips = await agendaForDate(db, today);
    const { rows } = await db.query(
      `SELECT * FROM bookings WHERE status = 'confirmed' AND start_at >= $1 ORDER BY start_at LIMIT 1`,
      [addMinutes(now(), -20)],
    );
    const next = rows[0] ? driverBookingView(rows[0]) : null;
    if (next) next.dateLabel = formatLongDate(rows[0].start_at);
    const review = await reviewCount(db);
    res.json({ date: today, dateLabel: formatLongDate(now()), trips, next, nextIsToday: next?.date === today, reviewCount: review });
  }));

  r.get('/api/chofer/agenda', wrap(async (req, res) => {
    const date = String(req.query.date || '');
    if (!isValidDate(date)) throw new AppError(400, 'date', 'Fecha inválida');
    const from = localToDate(date, '00:00');
    const to = localToDate(addDays(date, 1), '00:00');
    const { rows: blocks } = await db.query(
      `SELECT id, lower(period) AS start, upper(period) AS "end", reason FROM blocks WHERE period && tstzrange($1,$2) ORDER BY lower(period)`,
      [from, to],
    );
    res.json({
      date,
      dateLabel: formatLongDate(from),
      trips: await agendaForDate(db, date),
      blocks: blocks.map((b) => blockView(b)),
    });
  }));

  // Comparación de caminos para el chofer: todos los caminos que da el mapa, con duración, km, peajes, total
  // y los tramos que él marcó en mal estado que atraviesa cada uno.
  r.post('/api/chofer/cotizar', wrap(async (req, res) => {
    const options = await createRouteOptions(deps, req.body || {}, { all: true });
    const settings = await getSettings(db);
    const fastest = Math.min(...options.map((q) => q.duration_min));
    const views = options.map((q) => {
      const v = quoteView(q, settings);
      const hits = q.road_hits || [];
      const extra = q.duration_min - fastest;
      v.roadHits = hits;
      v.compare = [
        extra ? `${extra} min más que el más rápido` : 'El más rápido',
        v.tollPending ? 'Peaje a confirmar' : v.toll ? `Peaje ${formatArs(v.toll)}` : 'Sin peaje',
        ...(hits.length
          ? hits.map((h) => `Pasa por ${h.label} (${h.kindLabel})`)
          : options.some((o) => (o.road_hits || []).length) ? ['Evita las cuadras que marcaste'] : []),
      ];
      return v;
    });
    res.json({
      quote: views[0],
      options: views,
      trafficNote: maps.name === 'google'
        ? 'Los tiempos son los que estima Google para ese camino.'
        : 'Los tiempos no incluyen el tránsito del momento (el mapa gratuito no lo informa); se les suma el colchón por contratiempos. El tránsito en vivo lo ves en Waze.',
      roadNote: 'Solo se comparan las cuadras que marcaste. Que un camino no pase por ninguna no significa que esté en buen estado.',
    });
  }));

  // Tramos en mal estado que marca Nicolas.
  r.get('/api/chofer/tramos', wrap(async (req, res) => {
    const { rows } = await db.query('SELECT * FROM road_reports ORDER BY resolved_at NULLS FIRST, created_at DESC LIMIT 100');
    res.json({ reports: rows.map(roadReportView) });
  }));
  r.post('/api/chofer/tramos', wrap(async (req, res) => {
    const { fromId, toId, kind, note, session } = req.body || {};
    if (!['pozos', 'lomas', 'calzada', 'otro'].includes(kind)) throw new AppError(400, 'kind', 'Elegí qué problema tiene.', { field: 'kind' });
    const [a, b] = await Promise.all([maps.resolve(String(fromId || ''), session), maps.resolve(String(toId || ''), session)]);
    if (!a.ok) throw new AppError(422, 'from', 'Elegí de la lista dónde empieza el tramo (calle y altura).', { field: 'from' });
    if (!b.ok) throw new AppError(422, 'to', 'Elegí de la lista dónde termina el tramo (calle y altura).', { field: 'to' });
    const street = (l) => String(l).split(',')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^(av\.?|avenida|calle|pje\.?|pasaje)\s+/, '').replace(/\s*\d+\s*$/, '').trim();
    if (!String(fromId).startsWith('prueba-') && street(a.place.label) !== street(b.place.label)) {
      throw new AppError(422, 'to', 'El inicio y el final tienen que ser de la misma calle (por ejemplo, Belgrano 300 y Belgrano 400).', { field: 'to' });
    }
    const meters = Math.hypot((a.place.lat - b.place.lat) * 110540, (a.place.lng - b.place.lng) * 111320 * Math.cos((a.place.lat * Math.PI) / 180));
    if (meters < 20) throw new AppError(422, 'to', 'El tramo es demasiado corto: elegí la altura donde termina (por ejemplo, 300 y 400).', { field: 'to' });
    if (meters > 2000) throw new AppError(422, 'to', 'El tramo es muy largo (más de 2 km). Marcá cuadras o tramos más cortos.', { field: 'to' });
    const first = (l) => String(l).split(',')[0].trim();
    const place = String(a.place.label).split(',').slice(1, 2).join('').trim();
    const label = `${first(a.place.label)} a ${first(b.place.label)}${place ? `, ${place}` : ''}`;
    const { rows: [row] } = await db.query(
      `INSERT INTO road_reports (label, kind, note, from_label, from_lat, from_lng, to_label, to_lat, to_lng)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [label, kind, String(note || '').slice(0, 300) || null, a.place.label, a.place.lat, a.place.lng, b.place.label, b.place.lat, b.place.lng],
    );
    res.status(201).json({ report: roadReportView(row) });
  }));
  r.post('/api/chofer/tramos/:id/quitar', wrap(async (req, res) => {
    const { rows: [row] } = await db.query('UPDATE road_reports SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL RETURNING *', [Number(req.params.id) || 0]);
    if (!row) throw new AppError(404, 'not_found', 'No se encontró esa marca.');
    res.json({ report: roadReportView(row) });
  }));

  r.post('/api/chofer/viajes', wrap(async (req, res) => {
    const b = req.body || {};
    if (!isValidDate(String(b.date || '')) || !isValidTime(String(b.time || ''))) throw new AppError(400, 'date', 'Indicá fecha y hora de salida.');
    res.status(201).json(await createDriverTrip(deps, b));
  }));

  r.post('/api/chofer/viajes/:id/cancelar', wrap(async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw new AppError(404, 'not_found', 'No se encontró el viaje.');
    res.json(await cancelBooking(db, req.params.id));
  }));

  r.get('/api/chofer/horarios', wrap(async (req, res) => {
    res.json({ hours: await getWeeklyHours(db) });
  }));

  r.put('/api/chofer/horarios', wrap(async (req, res) => {
    const hours = Array.isArray(req.body?.hours) ? req.body.hours : null;
    if (!hours || hours.length > 50) throw new AppError(400, 'hours', 'Horarios inválidos');
    for (const h of hours) {
      if (!Number.isInteger(h.weekday) || h.weekday < 0 || h.weekday > 6 || !isValidTime(h.start) || !(isValidTime(h.end) || h.end === '24:00')) {
        throw new AppError(400, 'hours', 'Revisá los horarios: usá el formato 08:00.');
      }
      if (timeToMinutes(h.end === '24:00' ? '23:59' : h.end) <= timeToMinutes(h.start)) throw new AppError(400, 'hours', 'La hora de fin tiene que ser posterior a la de inicio.');
    }
    await tx(db, async (c) => {
      await c.query('DELETE FROM weekly_hours');
      for (const h of hours) {
        await c.query('INSERT INTO weekly_hours (weekday, start_time, end_time) VALUES ($1,$2,$3)', [h.weekday, h.start, h.end === '24:00' ? '23:59' : h.end]);
      }
    });
    res.json({ hours: await getWeeklyHours(db) });
  }));

  r.get('/api/chofer/bloqueos', wrap(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, lower(period) AS start, upper(period) AS "end", reason FROM blocks WHERE upper(period) > $1 ORDER BY lower(period) LIMIT 200`,
      [now()],
    );
    res.json({ blocks: rows.map(blockView) });
  }));

  r.post('/api/chofer/bloqueos', wrap(async (req, res) => {
    const { date, dateTo, allDay, start, end, reason } = req.body || {};
    if (!isValidDate(String(date || ''))) throw new AppError(400, 'date', 'Elegí la fecha a bloquear.');
    let from;
    let to;
    if (allDay) {
      const last = dateTo && isValidDate(dateTo) && dateTo >= date ? dateTo : date;
      from = localToDate(date, '00:00');
      to = localToDate(addDays(last, 1), '00:00');
    } else {
      if (!isValidTime(String(start || '')) || !isValidTime(String(end || '')) || end <= start) throw new AppError(400, 'time', 'Indicá hora de inicio y de fin (la de fin, posterior).');
      from = localToDate(date, start);
      to = localToDate(date, end);
    }
    const { rows: [b] } = await db.query(
      `INSERT INTO blocks (period, reason) VALUES (tstzrange($1,$2), $3) RETURNING id, lower(period) AS start, upper(period) AS "end", reason`,
      [from, to, String(reason || '').slice(0, 200) || null],
    );
    const { rows: overlap } = await db.query(
      `SELECT count(*)::int AS n FROM bookings WHERE status IN ('confirmed','hold') AND occupied && tstzrange($1,$2)`,
      [from, to],
    );
    res.status(201).json({ block: blockView(b), overlappingTrips: overlap[0].n });
  }));

  r.delete('/api/chofer/bloqueos/:id', wrap(async (req, res) => {
    await db.query('DELETE FROM blocks WHERE id = $1', [Number(req.params.id) || 0]);
    res.json({ ok: true });
  }));

  r.get('/api/chofer/ajustes', wrap(async (req, res) => {
    res.json({ ...settingsView(await getSettings(db), cfg), mercadopago: await mpStatus() });
  }));

  r.put('/api/chofer/ajustes', wrap(async (req, res) => {
    const b = req.body || {};
    const patch = {};
    if ('businessName' in b) patch.business_name = b.businessName;
    if ('businessPhone' in b) patch.business_phone = b.businessPhone ? String(b.businessPhone) : null;
    if ('driverPhone' in b) {
      if (!b.driverPhone) patch.driver_phone = null;
      else {
        const p = normalizeArPhone(b.driverPhone);
        if (!p) throw new AppError(400, 'driverPhone', 'Revisá tu celular (código de área sin 0 y número sin 15).', { field: 'driverPhone' });
        patch.driver_phone = p;
      }
    }
    if ('pickupAvoidTolls' in b) patch.pickup_avoid_tolls = b.pickupAvoidTolls === true;
    if ('avoidUnpaved' in b) patch.avoid_unpaved = b.avoidUnpaved === true;
    for (const [k, col] of [['ratePerKm', 'rate_per_km'], ['marginMin', 'margin_min'], ['bufferPct', 'buffer_pct'], ['bufferMin', 'buffer_min'], ['slotStepMin', 'slot_step_min'], ['minNoticeMin', 'min_notice_min'], ['holdMin', 'hold_min'], ['horizonDays', 'horizon_days'], ['maxPassengers', 'max_passengers']]) {
      if (k in b) patch[col] = Number(b[k]);
    }
    try {
      res.json(settingsView(await updateSettings(db, patch), cfg));
    } catch (err) {
      if (err.field) throw new AppError(400, 'invalid', `Revisá el valor de "${FIELD_LABELS[err.field] || err.field}".`, { field: err.field });
      throw err;
    }
  }));

  // Base de salida: desde dónde sale Nicolas al empezar la jornada (para el primer viaje del día).
  r.put('/api/chofer/base', wrap(async (req, res) => {
    const id = String(req.body?.placeId || '');
    const r2 = await deps.maps.resolve(id, String(req.body?.session || '') || undefined);
    if (!r2.ok) throw new AppError(422, 'base', 'Elegí la dirección de la lista de sugerencias, con calle y número.', { field: 'base' });
    await db.query('UPDATE settings SET base_label = $1, base_lat = $2, base_lng = $3, updated_at = now() WHERE id = 1', [r2.place.label, r2.place.lat, r2.place.lng]);
    res.json(settingsView(await getSettings(db), cfg));
  }));

  // Ejemplos de Ituzaingó con tiempos de prueba (solo fuera de producción).
  r.post('/api/chofer/ejemplos', wrap(async (req, res) => {
    if (cfg.appEnv === 'production') throw new AppError(400, 'not_allowed', 'Los ejemplos no están disponibles en producción.');
    const { date, set } = req.body || {};
    if (!isValidDate(String(date || ''))) throw new AppError(400, 'date', 'Elegí el día para cargar el ejemplo.');
    const trips = [['08:00', 'ana', 'muni', 'Ejemplo · Ana']];
    if (set === 'siguiente') trips.push(['09:00', 'estacion', 'udaondo', 'Ejemplo · Estación']);
    const created = [];
    for (const [time, from, to, name] of trips) {
      const quote = await createQuote(deps, { originId: `prueba-${from}`, destinationId: `prueba-${to}` });
      created.push(await createDriverTrip(deps, { date, time, name, phone: '1100000000', quoteId: quote.id, paymentStatus: 'cash', notes: 'Viaje de ejemplo con tiempos de prueba' }));
    }
    res.status(201).json({ trips: created });
  }));
  r.delete('/api/chofer/ejemplos', wrap(async (req, res) => {
    const { rowCount } = await db.query(
      `UPDATE bookings SET status = 'cancelled', hold_expires_at = NULL
        WHERE passenger_name LIKE 'Ejemplo ·%' AND status IN ('hold', 'confirmed')`,
    );
    res.json({ cancelled: rowCount });
  }));

  r.get('/api/chofer/revisar', wrap(async (req, res) => {
    const { rows: bookings } = await db.query(
      `SELECT * FROM bookings WHERE review_reason IS NOT NULL AND resolved_at IS NULL ORDER BY start_at`,
    );
    const { rows: pays } = await db.query(
      `SELECT p.*, b.code, b.passenger_name, b.passenger_phone, b.start_at
         FROM payments p LEFT JOIN bookings b ON b.id = p.booking_id
        WHERE p.review_reason IS NOT NULL AND p.resolved_at IS NULL ORDER BY p.created_at DESC`,
    );
    res.json({
      bookings: bookings.map((b) => ({ ...driverBookingView(b), dateLabel: formatLongDate(b.start_at) })),
      payments: pays.map((p) => ({
        id: p.id, provider: p.provider, providerPaymentId: p.provider_payment_id, status: p.status, amount: Number(p.amount),
        reason: p.review_reason, code: p.code, passengerName: p.passenger_name, passengerPhoneLabel: formatPhone(p.passenger_phone), passengerPhone: p.passenger_phone,
        when: p.start_at ? `${formatLongDate(p.start_at)} ${formatTime(p.start_at)} h` : null,
      })),
    });
  }));

  r.post('/api/chofer/revisar/reserva/:id/resolver', wrap(async (req, res) => {
    await db.query('UPDATE bookings SET resolved_at = now() WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  }));

  r.post('/api/chofer/revisar/pago/:id/resolver', wrap(async (req, res) => {
    await db.query('UPDATE payments SET resolved_at = now() WHERE id = $1', [Number(req.params.id) || 0]);
    res.json({ ok: true });
  }));

  r.get('/api/chofer/mensajes', wrap(async (req, res) => {
    const { rows } = await db.query(
      `SELECT n.*, b.code FROM notifications n JOIN bookings b ON b.id = n.booking_id ORDER BY n.created_at DESC, n.id DESC LIMIT 100`,
    );
    // Qué falta para que los mensajes salgan de verdad (se muestra en el panel).
    const missing = [];
    if (messenger.name !== 'whatsapp') {
      missing.push('WHATSAPP_TOKEN (token permanente de la app de Meta)', 'WHATSAPP_PHONE_NUMBER_ID (número de WhatsApp Business)',
        'Plantillas aprobadas por Meta: viaje_confirmado_pasajero y viaje_confirmado_chofer');
    }
    if (messenger.name === 'whatsapp' && !cfg.messaging.whatsappVerifyToken) missing.push('WHATSAPP_VERIFY_TOKEN (para recibir la confirmación de entrega)');
    const s2 = await getSettings(db);
    if (!s2.driver_phone && !cfg.driverPhone) missing.push('Tu celular para avisos (en Tarifa y ajustes)');
    res.json({
      channel: messenger.name,
      missing,
      driverPhoneLabel: formatPhone(s2.driver_phone || cfg.driverPhone),
      messages: rows.map((n) => ({
        id: n.id, code: n.code, recipient: n.recipient, kind: n.kind, status: n.status, attempts: n.attempts, channel: n.channel,
        toLabel: n.to_phone ? formatPhone(n.to_phone) : null, body: n.body, error: n.last_error, createdAt: n.created_at,
        deliveredAt: n.delivered_at, providerStatus: n.provider_status,
      })),
    });
  }));

  r.post('/api/chofer/mensajes/:id/reintentar', wrap(async (req, res) => {
    res.json(await retryNotification(db, messenger, cfg, Number(req.params.id) || 0));
  }));

  // Peajes detectados en los caminos y sus importes (por sentido y franja horaria).
  r.get('/api/chofer/peajes', wrap(async (req, res) => {
    const { rows: plazas } = await db.query(
      `SELECT p.*, (SELECT count(*)::int FROM toll_booths b WHERE b.plaza_id = p.id) AS booths FROM toll_plazas p
        WHERE $1 OR p.source <> 'prueba' ORDER BY p.source, p.name`,
      [cfg.appEnv !== 'production'],
    );
    const { rows: rates } = await db.query(
      `SELECT id, plaza_id, direction, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end", amount FROM toll_rates ORDER BY start_time NULLS FIRST`,
    );
    res.json({
      plazas: plazas.map((p) => ({
        id: p.id, name: p.name, operator: p.operator, lat: p.lat, lng: p.lng, source: p.source,
        rates: rates.filter((r) => r.plaza_id === p.id).map((r) => ({ direction: r.direction, start: r.start, end: r.end, amount: Number(r.amount) })),
      })),
    });
  }));
  r.put('/api/chofer/peajes/:id', wrap(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const { name, rates } = req.body || {};
    if (!Array.isArray(rates) || rates.length > 20) throw new AppError(400, 'rates', 'Revisá los importes.');
    for (const r of rates) {
      if (!['ambos', 'hacia_capital', 'hacia_provincia'].includes(r.direction)) throw new AppError(400, 'rates', 'Elegí el sentido.');
      if (!Number.isFinite(Number(r.amount)) || Number(r.amount) < 0 || Number(r.amount) > 1e7) throw new AppError(400, 'rates', 'Revisá el importe.');
      if ((r.start || r.end) && !(isValidTime(String(r.start)) && isValidTime(String(r.end)))) throw new AppError(400, 'rates', 'Revisá la franja horaria (formato 07:00).');
    }
    await tx(db, async (c) => {
      const { rowCount } = await c.query('UPDATE toll_plazas SET name = COALESCE(NULLIF($2, \'\'), name) WHERE id = $1', [id, String(name || '').slice(0, 120)]);
      if (!rowCount) throw new AppError(404, 'not_found', 'No se encontró el peaje.');
      await c.query('DELETE FROM toll_rates WHERE plaza_id = $1', [id]);
      for (const r of rates) {
        await c.query('INSERT INTO toll_rates (plaza_id, direction, start_time, end_time, amount) VALUES ($1,$2,$3,$4,$5)',
          [id, r.direction, r.start || null, r.start ? r.end : null, Number(r.amount)]);
      }
    });
    res.json({ ok: true });
  }));

  r.post('/api/chofer/vencer-retenciones', wrap(async (req, res) => {
    await expireHolds(db);
    res.json({ ok: true });
  }));

  return r;
}

const FIELD_LABELS = {
  business_name: 'Nombre del servicio', rate_per_km: 'Tarifa por kilómetro', margin_min: 'Margen entre viajes', buffer_pct: 'Colchón por contratiempos (%)', buffer_min: 'Colchón mínimo (minutos)',
  slot_step_min: 'Intervalo de horarios', min_notice_min: 'Anticipación mínima', hold_min: 'Tiempo para pagar', horizon_days: 'Días hacia adelante', max_passengers: 'Pasajeros como máximo',
};

async function reviewCount(db) {
  const { rows } = await db.query(
    `SELECT (SELECT count(*) FROM bookings WHERE review_reason IS NOT NULL AND resolved_at IS NULL)
          + (SELECT count(*) FROM payments WHERE review_reason IS NOT NULL AND resolved_at IS NULL) AS n`,
  );
  return Number(rows[0].n);
}

function roadReportView(r) {
  return {
    id: r.id, label: r.label, kind: r.kind, kindLabel: KIND_LABELS[r.kind], note: r.note,
    from: { label: r.from_label, lat: r.from_lat, lng: r.from_lng },
    to: { label: r.to_label, lat: r.to_lat, lng: r.to_lng },
    since: formatLongDate(r.created_at), sinceAt: r.created_at,
    resolved: Boolean(r.resolved_at), resolvedLabel: r.resolved_at ? formatLongDate(r.resolved_at) : null,
  };
}

function blockView(b) {
  const s = localParts(b.start);
  const e = localParts(new Date(b.end.getTime() - 1));
  const allDay = s.time === '00:00' && localParts(b.end).time === '00:00';
  return {
    id: b.id,
    reason: b.reason,
    allDay,
    startDate: s.date,
    endDate: e.date,
    start: s.time,
    end: localParts(b.end).time,
    label: allDay
      ? (s.date === e.date ? `${formatLongDate(b.start)} · todo el día` : `Del ${formatLongDate(b.start)} al ${formatLongDate(new Date(b.end.getTime() - 1))}`)
      : `${formatLongDate(b.start)} · ${formatTime(b.start)} a ${formatTime(b.end)} h`,
  };
}

function settingsView(s, cfg) {
  return {
    businessName: s.business_name,
    businessPhone: s.business_phone,
    driverPhone: s.driver_phone || cfg.driverPhone || null,
    driverPhoneLabel: formatPhone(s.driver_phone || cfg.driverPhone),
    ratePerKm: Number(s.rate_per_km),
    marginMin: s.margin_min,
    bufferPct: s.buffer_pct,
    pickupAvoidTolls: s.pickup_avoid_tolls,
    avoidUnpaved: s.avoid_unpaved,
    bufferMin: s.buffer_min,
    base: s.base_label ? { label: s.base_label, lat: s.base_lat, lng: s.base_lng } : null,
    examples: cfg.appEnv !== 'production',
    slotStepMin: s.slot_step_min,
    minNoticeMin: s.min_notice_min,
    holdMin: s.hold_min,
    horizonDays: s.horizon_days,
    maxPassengers: s.max_passengers,
    integrations: {
      maps: cfg.demo.maps ? 'demo' : cfg.maps.provider === 'google' ? 'google' : 'osm',
      payments: cfg.demo.payments ? 'demo' : 'mercadopago',
      messaging: cfg.demo.messaging ? (cfg.appEnv === 'production' ? 'none' : 'demo') : 'whatsapp',
    },
  };
}
