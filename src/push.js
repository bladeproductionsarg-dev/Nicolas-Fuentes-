// Notificaciones web (Web Push) al panel del chofer. Funcionan con el navegador del celular
// (Chrome en Android; Safari en iPhone si el panel se agrega a la pantalla de inicio).
import webpush from 'web-push';

export function createPush(db, cfg, { sendImpl } = {}) {
  let keysCache = null;

  async function keys() {
    if (keysCache) return keysCache;
    const { rows: [s] } = await db.query('SELECT vapid_public, vapid_private FROM settings WHERE id = 1');
    if (s.vapid_public && s.vapid_private) {
      keysCache = { publicKey: s.vapid_public, privateKey: s.vapid_private };
    } else {
      const k = webpush.generateVAPIDKeys();
      // Si dos procesos arrancan a la vez, gana el primero que las guardó.
      await db.query('UPDATE settings SET vapid_public = $1, vapid_private = $2 WHERE id = 1 AND vapid_public IS NULL', [k.publicKey, k.privateKey]);
      keysCache = null;
      return keys();
    }
    return keysCache;
  }

  async function send(subscription, payload) {
    if (sendImpl) return sendImpl(subscription, payload);
    const k = await keys();
    const subject = /^https:\/\//.test(cfg.publicUrl) ? cfg.publicUrl : 'mailto:avisos@example.com';
    return webpush.sendNotification(subscription, JSON.stringify(payload), {
      vapidDetails: { subject, publicKey: k.publicKey, privateKey: k.privateKey },
      TTL: 24 * 3600,
      urgency: 'high',
      timeout: 10000,
    });
  }

  return {
    async publicKey() {
      return (await keys()).publicKey;
    },

    async subscribe(sub, device) {
      if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
        const err = new Error('Suscripción inválida');
        err.status = 400;
        throw err;
      }
      await db.query(
        `INSERT INTO push_subscriptions (endpoint, keys, device) VALUES ($1, $2, $3)
         ON CONFLICT (endpoint) DO UPDATE SET keys = EXCLUDED.keys, device = EXCLUDED.device`,
        [sub.endpoint, JSON.stringify({ p256dh: sub.keys.p256dh, auth: sub.keys.auth }), String(device || '').slice(0, 120) || null],
      );
    },

    async unsubscribe(endpoint) {
      await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [String(endpoint || '')]);
    },

    async count() {
      const { rows } = await db.query('SELECT count(*)::int AS n FROM push_subscriptions');
      return rows[0].n;
    },

    /** Envía a todos los dispositivos del chofer. Devuelve cuántos lo recibieron. */
    async notifyAll(payload) {
      const { rows } = await db.query('SELECT * FROM push_subscriptions ORDER BY id');
      let delivered = 0;
      const errors = [];
      for (const s of rows) {
        try {
          await send({ endpoint: s.endpoint, keys: s.keys }, payload);
          delivered++;
          await db.query('UPDATE push_subscriptions SET last_ok_at = now() WHERE id = $1', [s.id]);
        } catch (err) {
          // 404/410: el navegador dio de baja la suscripción; se borra.
          if (err.statusCode === 404 || err.statusCode === 410) await db.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]);
          errors.push(err.message || String(err));
        }
      }
      return { devices: rows.length, delivered, errors };
    },
  };
}
