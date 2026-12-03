import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicRoutes } from './routes/public.js';
import { driverRoutes } from './routes/driver.js';
import { demoRoutes } from './routes/demo.js';
import { createAuth } from './auth.js';
import { createMaps } from './maps/index.js';
import { createPayments } from './payments/index.js';
import { createMessenger } from './messaging/index.js';
import { createPush } from './push.js';
import { createMpAccount } from './payments/account.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

/** Arma la aplicación. Las pruebas pueden inyectar proveedores propios. */
export function createApp({ db, cfg, maps, mpFactory, mpFetch, messenger, push }) {
  const mpAccount = createMpAccount({ db, cfg, ...(mpFetch ? { fetchImpl: mpFetch } : {}) });
  const deps = {
    db,
    cfg,
    mpAccount,
    maps: maps || createMaps(cfg),
    payments: createPayments(cfg, db, mpAccount, mpFactory ? { mpFactory } : {}),
    messenger: messenger || createMessenger(cfg),
    push: push || createPush(db, cfg),
  };
  // Los avisos al chofer salen primero como notificación web.
  deps.messenger.push = deps.push;
  const auth = createAuth(cfg);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Los mosaicos de OpenStreetMap exigen saber desde qué sitio se piden (solo el dominio, sin la ruta).
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; form-action 'self' https://www.mercadopago.com.ar https://sandbox.mercadopago.com.ar");
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Se guarda el cuerpo crudo para verificar firmas de webhooks (WhatsApp).
  app.use(express.json({ limit: '100kb', verify: (req, res, buf) => { req.rawBody = buf; } }));

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use(publicRoutes(deps));
  app.use(driverRoutes(deps, auth));
  if (cfg.appEnv !== 'production') {
    app.use(demoRoutes(deps));
    app.get('/demo/pago/:id', (req, res) => res.sendFile(path.join(publicDir, 'demo', 'pago.html')));
  }

  // Leaflet (mapa) servido desde el propio sitio.
  app.use('/vendor/leaflet', express.static(path.join(here, '..', 'node_modules', 'leaflet', 'dist'), { maxAge: '7d' }));
  // Fuentes e íconos casi nunca cambian: el celular los guarda una semana y no los vuelve a pedir.
  app.use('/fonts', express.static(path.join(publicDir, 'fonts'), { maxAge: '30d', immutable: true }));
  // Páginas, scripts y estilos: el navegador pregunta siempre si cambiaron (si no, responde 304 sin bajar nada).
  // Así una versión nueva se ve al instante, sin tener que borrar la caché.
  app.use(express.static(publicDir, { index: 'index.html', extensions: ['html'], maxAge: 0, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  app.get('/reserva/:code', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
  app.get(['/chofer', '/chofer/*'], (req, res) => res.sendFile(path.join(publicDir, 'chofer', 'index.html')));

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found', message: 'No encontrado' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json', message: 'Datos inválidos' });
    const status = err.status && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error(err);
    res.status(status).json({
      error: err.code || 'error',
      message: status >= 500 && !err.code ? 'Ocurrió un problema. Probá de nuevo en unos minutos.' : err.message,
      ...(err.field ? { field: err.field } : {}),
      ...(err.reason ? { reason: err.reason } : {}),
      ...(err.suggestions ? { suggestions: err.suggestions } : {}),
    });
  });

  app.locals.deps = deps;
  return app;
}
