// Autenticación del panel del chofer: contraseña única (DRIVER_PASSWORD) y cookie firmada.
import crypto from 'node:crypto';

const COOKIE = 'chofer_sesion';
const MAX_AGE_S = 30 * 24 * 3600;

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createAuth(cfg) {
  const sign = (data) => crypto.createHmac('sha256', cfg.sessionSecret).update(data).digest('base64url');
  const attempts = new Map(); // ip → { count, until }

  function issue(res) {
    const payload = Buffer.from(JSON.stringify({ role: 'driver', exp: Date.now() + MAX_AGE_S * 1000 })).toString('base64url');
    const value = `${payload}.${sign(payload)}`;
    const secure = cfg.publicUrl.startsWith('https://') ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_S}${secure}`);
  }

  function clear(res) {
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  }

  function isAuthenticated(req) {
    const raw = parseCookies(req.headers.cookie)[COOKIE];
    if (!raw) return false;
    const [payload, sig] = raw.split('.');
    if (!payload || !sig) return false;
    const expected = sign(payload);
    if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return false;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
      return data.role === 'driver' && data.exp > Date.now();
    } catch {
      return false;
    }
  }

  function checkPassword(req, password) {
    const ip = req.ip || 'x';
    const a = attempts.get(ip);
    if (a && a.count >= 8 && a.until > Date.now()) return { ok: false, locked: true };
    const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
    const ok = crypto.timingSafeEqual(h(password), h(cfg.driverPassword));
    if (ok) attempts.delete(ip);
    else attempts.set(ip, { count: (a && a.until > Date.now() ? a.count : 0) + 1, until: Date.now() + 15 * 60000 });
    return { ok };
  }

  function requireDriver(req, res, next) {
    if (isAuthenticated(req)) return next();
    res.status(401).json({ error: 'unauthorized', message: 'Ingresá con tu contraseña.' });
  }

  return { issue, clear, isAuthenticated, checkPassword, requireDriver };
}
