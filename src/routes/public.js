import { routeAvailability } from '../schedule.js';
import { applyWhatsAppStatuses, verifyMetaSignature } from '../messaging/index.js';
import express from 'express';
import { getMonthCalendar, getDaySlots, expireHolds } from '../availability.js';
import { getSettings } from '../settings.js';
import {
  AppError, createQuote, createRouteOptions, priceQuoteAt, quoteView, checkQuoteFit, createBookingAndCheckout, retryPayment,
  findBooking, bookingPublicView, reconcile, processPaymentId,
} from '../bookings.js';
import { PAYMENT_METHOD_LABELS } from '../payments/index.js';
import { isValidDate, isValidTime, localParts, now } from '../time.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function validDateTime(date, time) {
  if (!isValidDate(String(date || ''))) throw new AppError(400, 'date', 'Elegí un día del calendario.');
  if (!isValidTime(String(time || ''))) throw new AppError(400, 'time', 'Elegí un horario.');
}

export function publicRoutes(deps) {
  const { db, cfg, maps, payments } = deps;
  const r = express.Router();
  const demoFlags = async () => {
    if (cfg.appEnv === 'production') return { maps: false, payments: false, messaging: false, any: false };
    const live = await payments.live();
    return { ...cfg.demo, payments: !live, any: cfg.demo.maps || cfg.demo.messaging || !live };
  };

  r.get('/api/config', wrap(async (req, res) => {
    const s = await getSettings(db);
    res.json({
      businessName: s.business_name,
      businessPhone: s.business_phone,
      today: localParts(now()).date,
      slotStepMin: s.slot_step_min,
      holdMin: s.hold_min,
      maxPassengers: s.max_passengers,
      paymentMethods: cfg.paymentMethods.map((id) => ({ id, label: PAYMENT_METHOD_LABELS[id] || id })),
      demo: await demoFlags(),
      whatsapp: !cfg.demo.messaging,
      appEnv: cfg.appEnv,
    });
  }));

  r.get('/api/calendar', wrap(async (req, res) => {
    const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
    if (!m || +m[2] < 1 || +m[2] > 12) throw new AppError(400, 'month', 'Mes inválido');
    res.json(await getMonthCalendar(db, +m[1], +m[2]));
  }));

  r.get('/api/slots', wrap(async (req, res) => {
    const date = String(req.query.date || '');
    if (!isValidDate(date)) throw new AppError(400, 'date', 'Fecha inválida');
    res.json({ date, slots: await getDaySlots(db, date) });
  }));

  r.get('/api/places', wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 120);
    if (q.length < 3) return res.json({ suggestions: [] });
    const suggestions = await maps.autocomplete(q, String(req.query.session || '').slice(0, 64) || undefined);
    res.json({ suggestions });
  }));

  // Ubicación de una sugerencia elegida (para marcarla en el mapa antes de calcular).
  r.get('/api/places/resolve', wrap(async (req, res) => {
    const r2 = await maps.resolve(String(req.query.id || ''), String(req.query.session || '') || undefined);
    if (!r2.ok && r2.code === 'not_precise') throw new AppError(422, 'not_precise', 'A esa dirección le falta la altura (el número de la calle). Escribí calle y número y elegila de la lista.');
    if (!r2.ok) throw new AppError(404, 'not_found', 'No encontramos esa dirección. Elegila de nuevo de la lista.');
    res.json({ place: { label: r2.place.label, lat: r2.place.lat, lng: r2.place.lng } });
  }));

  // Cotiza el recorrido y devuelve los horarios que el chofer realmente puede cumplir ese día
  // (y, si no hay, el próximo horario compatible). Con `time`, además evalúa esa hora puntual.
  r.post('/api/quote', wrap(async (req, res) => {
    const { originId, destinationId, sessionToken, date, time } = req.body || {};
    if (!isValidDate(String(date || ''))) throw new AppError(400, 'date', 'Elegí el día del viaje.');
    if (time !== undefined && time !== null && time !== '') validDateTime(date, time);
    const quote = await createQuote(deps, { originId, destinationId, sessionToken });
    const settings = await getSettings(db);
    await expireHolds(db);
    const availability = await routeAvailability(deps, quote, date);
    const fit = time ? await checkQuoteFit(deps, quote, date, time) : undefined;
    res.json({ quote: quoteView(quote, settings), availability, fit });
  }));

  // Caminos posibles para el recorrido (por ejemplo, autopista con peaje o calles internas), cada uno con su
  // precio (viaje + peajes) y los horarios que el chofer puede cumplir ese día con la duración de ese camino.
  r.post('/api/routes', wrap(async (req, res) => {
    const { originId, destinationId, sessionToken, date } = req.body || {};
    if (!isValidDate(String(date || ''))) throw new AppError(400, 'date', 'Elegí el día del viaje.');
    const options = await createRouteOptions(deps, { originId, destinationId, sessionToken });
    const settings = await getSettings(db);
    await expireHolds(db);
    const out = [];
    for (const q of options) {
      const availability = await routeAvailability(deps, q, date);
      // Si el peaje cambia según la franja horaria, cada horario lleva su propio total.
      if (q.price.varies) {
        for (const slot of availability.slots) {
          const p = await priceQuoteAt(db, q, slot.time);
          slot.total = p.total;
          slot.toll = p.toll;
        }
      }
      out.push({ quote: quoteView(q, settings), availability });
    }
    res.json({ options: out });
  }));

  // Importe final de un camino a una hora (para el resumen antes de pagar).
  r.get('/api/quotes/:id/price', wrap(async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw new AppError(404, 'quote_missing', 'No encontramos la cotización.');
    const time = String(req.query.time || '');
    if (!isValidTime(time)) throw new AppError(400, 'time', 'Elegí un horario.');
    const { rows: [q] } = await db.query('SELECT * FROM quotes WHERE id = $1', [req.params.id]);
    if (!q) throw new AppError(404, 'quote_missing', 'No encontramos la cotización. Volvé a calcular el viaje.');
    const p = await priceQuoteAt(db, q, time);
    res.json({
      trip: p.trip, toll: p.toll, total: p.total, pending: p.pending,
      tolls: p.items.map((i) => ({ name: i.name, amount: i.amount })),
    });
  }));

  r.post('/api/bookings', wrap(async (req, res) => {
    const { quoteId, date, time, name, phone, passengers, playlist, replace } = req.body || {};
    validDateTime(date, time);
    const { booking, checkout } = await createBookingAndCheckout(deps, { quoteId, date, time, name, phone, passengers, playlist, replace });
    res.status(201).json({ code: booking.code, token: booking.access_token, holdExpiresAt: booking.hold_expires_at, checkoutUrl: checkout.redirectUrl });
  }));

  r.get('/api/bookings/:code', wrap(async (req, res) => {
    await expireHolds(db);
    let b = await findBooking(db, req.params.code, req.query.t);
    if (await reconcile(deps, b)) b = await findBooking(db, req.params.code, req.query.t);
    res.json(await bookingPublicView(deps, b));
  }));

  r.post('/api/bookings/:code/retry', wrap(async (req, res) => {
    const { booking, checkout } = await retryPayment(deps, req.params.code, req.body?.t);
    res.json({ code: booking.code, holdExpiresAt: booking.hold_expires_at, checkoutUrl: checkout.redirectUrl });
  }));

  // Estados de entrega de WhatsApp (Meta). Verificación de la suscripción y firma de cada aviso.
  r.get('/api/webhooks/whatsapp', (req, res) => {
    const ok = req.query['hub.mode'] === 'subscribe' && cfg.messaging.whatsappVerifyToken && req.query['hub.verify_token'] === cfg.messaging.whatsappVerifyToken;
    if (!ok) return res.sendStatus(403);
    res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  });
  r.post('/api/webhooks/whatsapp', wrap(async (req, res) => {
    if (!verifyMetaSignature(cfg.messaging.whatsappAppSecret, req.rawBody, req.get('x-hub-signature-256'))) return res.sendStatus(401);
    await applyWhatsAppStatuses(db, req.body);
    res.sendStatus(200);
  }));

  // Notificación de Mercado Pago. Se valida la firma y luego se consulta el pago en la API:
  // el estado, el importe, la moneda y la reserva asociada se verifican del lado del servidor.
  r.post('/api/webhooks/mercadopago', wrap(async (req, res) => {
    const v = payments.mp.verifyWebhook({ headers: req.headers, query: req.query, body: req.body });
    const log = (valid, result) => db.query(
      'INSERT INTO webhook_events (provider, query, body, valid, result) VALUES ($1,$2,$3,$4,$5)',
      ['mercadopago', req.query, req.body ?? null, valid, result],
    ).catch(() => {});
    if (!v.ok) {
      await log(false, v.reason);
      return res.status(v.ignored ? 200 : 401).json({ ok: false });
    }
    try {
      const result = await processPaymentId(deps, v.paymentId, 'mercadopago');
      await log(true, result.outcome);
      res.json({ ok: true });
    } catch (err) {
      await log(true, `error: ${err.message}`);
      // 500 → Mercado Pago reintenta la notificación más tarde.
      res.status(err.status === 404 ? 200 : 500).json({ ok: false });
    }
  }));

  // Vuelta de Mercado Pago después de que el cliente autoriza la conexión de su cuenta.
  r.get('/api/mercadopago/callback', async (req, res) => {
    try {
      await deps.mpAccount.handleCallback(req.query.code, req.query.state);
      res.redirect('/chofer?ver=ajustes&mp=conectado');
    } catch (err) {
      console.warn('Conexión con Mercado Pago:', err.message);
      res.redirect(`/chofer?ver=ajustes&mp=error&motivo=${encodeURIComponent(err.message).slice(0, 300)}`);
    }
  });

  return r;
}
