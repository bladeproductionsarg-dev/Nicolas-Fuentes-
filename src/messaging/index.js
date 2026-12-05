// Avisos por WhatsApp (o modo demostración). Cada aviso se guarda en la tabla notifications
// antes de enviarse; la restricción UNIQUE(booking, destinatario, tipo) evita duplicados.
import { formatLongDate, formatTime, formatArs } from '../time.js';
import { getSettings } from '../settings.js';

import crypto from 'node:crypto';

export function createMessenger(cfg, { fetchImpl = fetch } = {}) {
  if (cfg.messaging.provider === 'whatsapp') return createWhatsApp(cfg.messaging, fetchImpl);
  return createDemoMessenger();
}

function createDemoMessenger() {
  return {
    name: 'demo',
    async send({ to }) {
      // En demo, un celular que termina en 0000 simula un envío fallido para probar el reintento.
      if (!to) throw new Error('Falta el número de destino');
      if (to.endsWith('0000')) throw new Error('Envío simulado con error (número terminado en 0000)');
      // Modo demostración: no sale ningún mensaje real.
      return { id: `demo-msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, simulated: true };
    },
  };
}

function createWhatsApp(m, fetchImpl) {
  return {
    name: 'whatsapp',
    async send({ to, template, params }) {
      if (!to) throw new Error('Falta el número de destino');
      const res = await fetchImpl(`https://graph.facebook.com/${m.whatsappApiVersion}/${m.whatsappPhoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${m.whatsappToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name: template,
            language: { code: m.templateLang },
            components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text) })) }],
          },
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || `WhatsApp respondió ${res.status}`);
      return { id: data.messages?.[0]?.id || null };
    },
  };
}

/** Texto y parámetros de cada aviso (los parámetros van, en este orden, a la plantilla de WhatsApp). */
export function buildMessage(booking, settings, recipient, kind) {
  const fecha = formatLongDate(booking.start_at);
  const hora = formatTime(booking.start_at);
  const total = formatArs(booking.total_ars);
  const camino = booking.route_label || 'Camino más rápido';
  const name = settings.business_name;
  const phone = `+${booking.passenger_phone}`;
  if (kind === 'confirmed' && recipient === 'passenger') {
    return {
      params: [booking.code, fecha, hora, booking.origin_label, booking.dest_label, camino, total],
      body: `Tu viaje está confirmado ✅\nCódigo: ${booking.code}\nFecha: ${fecha}\nTe buscamos a las ${hora} h\nEn: ${booking.origin_label}\nDestino: ${booking.dest_label}\nCamino: ${camino}\nTotal abonado: ${total}\n${name}`,
    };
  }
  if (kind === 'confirmed' && recipient === 'driver') {
    const pasajeros = booking.passengers ? (booking.passengers === 1 ? '1 pasajero' : `${booking.passengers} pasajeros`) : 'sin indicar';
    return {
      params: [hora, fecha, booking.origin_label, booking.dest_label, camino, booking.passenger_name, phone, total, booking.code, pasajeros],
      body: `Tenés un viaje confirmado 🚗\n⏰ BUSCALO A LAS ${hora} h · ${fecha}\n📍 EN: ${booking.origin_label}\nDestino: ${booking.dest_label}\nCamino: ${camino}\nPasajero: ${booking.passenger_name} · ${phone}\nViajan: ${pasajeros}${booking.playlist_url ? `\n🎵 Playlist: ${booking.playlist_url}` : ''}\nTotal abonado: ${total}\nCódigo: ${booking.code}`,
    };
  }
  if (kind === 'conflict' && recipient === 'passenger') {
    return {
      params: [booking.code, fecha, hora, total],
      body: `Recibimos tu pago de ${total} (código ${booking.code}), pero el horario del ${fecha} a las ${hora} h ya fue tomado por otra persona. Nos vamos a comunicar para ofrecerte otro horario o devolverte el dinero.\n${name}`,
    };
  }
  return {
    params: [booking.code, fecha, hora, total, booking.passenger_name, phone],
    body: `⚠️ Pago aprobado con horario ocupado\nCódigo: ${booking.code}\nFecha: ${fecha} ${hora} h\nImporte: ${total}\nPasajero: ${booking.passenger_name} (${phone})\nCoordiná otro horario o la devolución desde el panel.`,
  };
}

/** Registra los avisos de una reserva (dentro de la misma transacción que la confirma). */
export async function enqueueNotifications(client, booking, kind, channel) {
  const settings = await getSettings(client);
  for (const recipient of ['passenger', 'driver']) {
    const msg = buildMessage(booking, settings, recipient, kind);
    await client.query(
      `INSERT INTO notifications (booking_id, recipient, kind, channel, to_phone, body, params)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (booking_id, recipient, kind) DO NOTHING`,
      [booking.id, recipient, kind, channel, recipient === 'passenger' ? booking.passenger_phone : null, msg.body, JSON.stringify(msg.params)],
    );
  }
}

/** Contenido de la notificación web para el chofer. */
export function driverPushPayload(n) {
  const p = n.params || [];
  if (n.kind === 'conflict') {
    const [code, fecha, hora, total, nombre] = p;
    return { title: 'Pago con horario ocupado', body: `${nombre} pagó ${total} por el ${fecha} a las ${hora} h, pero ese horario ya está tomado. Revisalo en el panel.`, tag: code, url: '/chofer?ver=revisar' };
  }
  const [hora, fecha, origen, , camino, nombre, , total, code, pasajeros] = p;
  return { title: `Tenés un viaje confirmado · ${hora} h`, body: `Buscalo en ${origen}\n${fecha} · ${nombre}${pasajeros ? ` (${pasajeros})` : ''} · ${total}\n${camino}`, tag: code, url: '/chofer' };
}

async function sendClaimed(db, messenger, cfg, rows) {
  if (!rows.length) return [];
  const settings = await getSettings(db);
  const results = [];
  for (const n of rows) {
    const to = n.recipient === 'driver' ? settings.driver_phone || cfg.driverPhone || null : n.to_phone;
    try {
      // Al chofer primero se le avisa por notificación web (gratis); si no tiene ningún
      // dispositivo activado o no llega, se usa el canal de mensajes configurado.
      if (n.recipient === 'driver' && messenger.push) {
        const r = await messenger.push.notifyAll(driverPushPayload(n));
        if (r.delivered > 0) {
          // El servicio de notificaciones web acepta el aviso pero no confirma la entrega.
          await db.query(
            `UPDATE notifications SET status = 'accepted', sent_at = now(), channel = 'web', last_error = NULL WHERE id = $1`,
            [n.id],
          );
          results.push({ id: n.id, status: 'accepted', channel: 'web' });
          continue;
        }
        if (!to) {
          throw new Error(r.devices
            ? `No se pudo entregar el aviso web (${r.errors[0] || 'sin respuesta'}). Volvé a activar los avisos en el panel.`
            : 'No hay ningún celular con avisos activados: entrá al panel y tocá "Activar avisos".');
        }
      }
      if (!to) throw new Error('Falta el celular del chofer (cargalo en Ajustes)');
      const r = await messenger.send({ to, body: n.body, template: cfg.messaging.templates[`${n.recipient}:${n.kind}`], params: n.params });
      // "Aceptado" hasta que el proveedor confirme la entrega (webhook de estados); en demo, "simulado".
      const status = r.simulated ? 'simulated' : 'accepted';
      await db.query(
        `UPDATE notifications SET status = $4, sent_at = now(), to_phone = $2, provider_message_id = $3, channel = $5, last_error = NULL WHERE id = $1`,
        [n.id, to, r.id, status, messenger.name],
      );
      results.push({ id: n.id, status });
    } catch (err) {
      await db.query(`UPDATE notifications SET status = 'failed', to_phone = COALESCE($2, to_phone), last_error = $3 WHERE id = $1`, [n.id, to, String(err.message).slice(0, 500)]);
      results.push({ id: n.id, status: 'failed', error: err.message });
    }
  }
  return results;
}

/** Envía los avisos pendientes. Cada fila se "reclama" con un UPDATE para que nunca se envíe dos veces. */
export async function dispatchPending(db, messenger, cfg, { bookingId = null } = {}) {
  const { rows } = await db.query(
    `UPDATE notifications SET status = 'sending', attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM notifications
         WHERE status = 'pending' AND ($1::uuid IS NULL OR booking_id = $1::uuid)
         FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [bookingId],
  );
  return sendClaimed(db, messenger, cfg, rows);
}

/** Reintenta un aviso fallido (o trabado en "enviando" hace más de 5 minutos). Un aviso enviado no se reenvía. */
export async function retryNotification(db, messenger, cfg, id) {
  const { rows } = await db.query(
    `UPDATE notifications SET status = 'sending', attempts = attempts + 1
      WHERE id = $1 AND (status = 'failed' OR (status = 'sending' AND created_at < now() - interval '5 minutes'))
      RETURNING *`,
    [id],
  );
  if (!rows.length) return { id, status: 'not_retryable' };
  const [r] = await sendClaimed(db, messenger, cfg, rows);
  return r;
}

/**
 * Estados de entrega que informa WhatsApp (webhook): solo "delivered" o "read" marcan el aviso como entregado.
 * Devuelve cuántos avisos se actualizaron.
 */
export async function applyWhatsAppStatuses(db, body) {
  let updated = 0;
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      for (const st of change.value?.statuses || []) {
        if (!st.id) continue;
        if (st.status === 'delivered' || st.status === 'read') {
          const r = await db.query(
            `UPDATE notifications SET status = 'delivered', delivered_at = COALESCE(delivered_at, now()), provider_status = $2, last_error = NULL
              WHERE provider_message_id = $1 AND status IN ('accepted', 'delivered', 'failed')`,
            [st.id, st.status],
          );
          updated += r.rowCount;
        } else if (st.status === 'failed') {
          const err = st.errors?.[0];
          const r = await db.query(
            `UPDATE notifications SET status = 'failed', provider_status = 'failed', last_error = $2
              WHERE provider_message_id = $1 AND status <> 'delivered'`,
            [st.id, String(err ? `${err.title || 'Error'}${err.code ? ` (${err.code})` : ''}` : 'WhatsApp no pudo entregar el mensaje').slice(0, 500)],
          );
          updated += r.rowCount;
        } else {
          const r = await db.query(`UPDATE notifications SET provider_status = $2 WHERE provider_message_id = $1 AND status = 'accepted'`, [st.id, st.status]);
          updated += r.rowCount;
        }
      }
    }
  }
  return updated;
}

/** Firma de Meta (X-Hub-Signature-256) del cuerpo crudo del webhook. */
export function verifyMetaSignature(appSecret, rawBody, header) {
  if (!appSecret) return true;
  if (!header || !rawBody) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  return expected.length === header.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(header));
}
