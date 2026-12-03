// Conexión de la cuenta de Mercado Pago del cliente por OAuth.
// La agencia crea UNA aplicación en su propia cuenta (MP_CLIENT_ID / MP_CLIENT_SECRET) y cada
// cliente toca "Conectar Mercado Pago" en su panel: los pagos de los pasajeros entran a la cuenta
// del cliente, sin compartir contraseñas ni claves.
import crypto from 'node:crypto';

const AUTH_URL = 'https://auth.mercadopago.com.ar/authorization';
const API = 'https://api.mercadopago.com';

export function createVault(secret) {
  const key = crypto.createHash('sha256').update(`mp-tokens:${secret}`).digest();
  return {
    seal(text) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
      return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
    },
    open(sealed) {
      try {
        const [iv, tag, enc] = String(sealed).split('.').map((x) => Buffer.from(x, 'base64url'));
        const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
        d.setAuthTag(tag);
        return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
  };
}

export function createMpAccount({ db, cfg, fetchImpl = fetch }) {
  const mp = cfg.mercadopago;
  const vault = createVault(cfg.sessionSecret);
  const oauthEnabled = () => Boolean(mp.clientId && mp.clientSecret);
  const redirectUri = () => `${cfg.publicUrl}/api/mercadopago/callback`;

  async function row() {
    const { rows } = await db.query(
      'SELECT mp_user_id, mp_nickname, mp_access_token, mp_refresh_token, mp_expires_at, mp_live, mp_connected_at FROM settings WHERE id = 1',
    );
    return rows[0];
  }

  async function oauthToken(body) {
    const res = await fetchImpl(`${API}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: mp.clientId, client_secret: mp.clientSecret, ...body }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      const err = new Error(`Mercado Pago no autorizó la conexión (${data.message || data.error || res.status})`);
      err.status = 502;
      throw err;
    }
    return data;
  }

  async function save(t) {
    let nickname = null;
    try {
      const me = await fetchImpl(`${API}/users/me`, { headers: { Authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(8000) });
      const u = await me.json();
      nickname = u.nickname || u.email || null;
    } catch { /* sin nombre */ }
    await db.query(
      `UPDATE settings SET mp_user_id = $1, mp_nickname = COALESCE($2, mp_nickname), mp_access_token = $3, mp_refresh_token = $4,
              mp_expires_at = $5, mp_live = $6, mp_connected_at = COALESCE(mp_connected_at, now()),
              simulated_payments = false WHERE id = 1`,
      [String(t.user_id ?? ''), nickname, vault.seal(t.access_token), t.refresh_token ? vault.seal(t.refresh_token) : null,
        new Date(Date.now() + (Number(t.expires_in) || 15552000) * 1000), t.live_mode !== false],
    );
  }

  return {
    oauthEnabled,
    redirectUri,

    async status() {
      const r = await row();
      return {
        oauthEnabled: oauthEnabled(),
        connected: Boolean(r.mp_access_token),
        nickname: r.mp_nickname,
        live: r.mp_live,
        connectedAt: r.mp_connected_at,
        usingAgencyToken: !r.mp_access_token && Boolean(mp.accessToken),
      };
    },

    /** URL de Mercado Pago para que el cliente autorice. El "state" evita que otro sitio conecte otra cuenta. */
    async authorizationUrl() {
      if (!oauthEnabled()) {
        const err = new Error('Falta configurar la aplicación de Mercado Pago (MP_CLIENT_ID y MP_CLIENT_SECRET).');
        err.status = 400;
        throw err;
      }
      const state = crypto.randomBytes(24).toString('base64url');
      await db.query(`DELETE FROM oauth_states WHERE expires_at < now()`);
      await db.query(`INSERT INTO oauth_states (state, expires_at) VALUES ($1, now() + interval '15 minutes')`, [state]);
      const q = new URLSearchParams({ client_id: mp.clientId, response_type: 'code', platform_id: 'mp', state, redirect_uri: redirectUri() });
      return `${AUTH_URL}?${q}`;
    },

    async handleCallback(code, state) {
      const { rows } = await db.query('DELETE FROM oauth_states WHERE state = $1 AND expires_at > now() RETURNING state', [String(state || '')]);
      if (!rows.length) {
        const err = new Error('El enlace de conexión venció. Volvé a tocar "Conectar Mercado Pago".');
        err.status = 400;
        throw err;
      }
      if (!code) {
        const err = new Error('No se autorizó la conexión.');
        err.status = 400;
        throw err;
      }
      const t = await oauthToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), ...(mp.oauthTest ? { test_token: true } : {}) });
      await save(t);
    },

    async disconnect() {
      await db.query(
        `UPDATE settings SET mp_user_id = NULL, mp_nickname = NULL, mp_access_token = NULL, mp_refresh_token = NULL,
                mp_expires_at = NULL, mp_live = NULL, mp_connected_at = NULL WHERE id = 1`,
      );
    },

    /**
     * Token para cobrar: el de la cuenta conectada del cliente (renovándolo si está por vencer)
     * o, si no hay ninguna conectada, MP_ACCESS_TOKEN (útil para pruebas). null si no hay ninguno.
     */
    async token() {
      const r = await row();
      if (!r.mp_access_token) return mp.accessToken || null;
      const access = vault.open(r.mp_access_token);
      if (!access) return mp.accessToken || null;
      const soon = r.mp_expires_at && r.mp_expires_at.getTime() - Date.now() < 7 * 24 * 3600 * 1000;
      if (soon && r.mp_refresh_token && oauthEnabled()) {
        try {
          const t = await oauthToken({ grant_type: 'refresh_token', refresh_token: vault.open(r.mp_refresh_token) });
          await save(t);
          return t.access_token;
        } catch (err) {
          console.warn('No se pudo renovar el token de Mercado Pago:', err.message);
        }
      }
      return access;
    },
  };
}
