import { loadConfig, validateConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { copyDatabase } from './db-copy.js';
import { createApp } from './app.js';
import { getSettings, updateSettings } from './settings.js';

const cfg = loadConfig();
const missing = validateConfig(cfg);
if (missing.length) {
  console.error(`Faltan variables de entorno para APP_ENV=${cfg.appEnv}:\n  - ${missing.join('\n  - ')}`);
  process.exit(1);
}

if (cfg.appEnv === 'production' && cfg.demo.messaging) {
  console.warn('WhatsApp no está conectado: los pasajeros ven la confirmación en la página y no reciben mensajes.');
}
if (cfg.neonUrlProblem) {
  console.warn(`NEON_DATABASE_URL ${cfg.neonUrlProblem}. Se sigue usando la base anterior (DATABASE_URL). Volvé a copiar la "Connection string" de Neon y pegala completa.`);
}
const db = createPool(cfg.databaseUrl);
await migrate(db);

// Traspaso a la base nueva (Neon): se copia todo una sola vez desde la base anterior.
if (cfg.copyFromDatabaseUrl) {
  const old = createPool(cfg.copyFromDatabaseUrl);
  try {
    console.log('Base de datos nueva configurada: revisando si hay que copiar los datos…');
    const r = await copyDatabase(old, db, { log: (m) => console.log(m) });
    console.log(r.copied ? 'Copia terminada.' : `No hacía falta copiar (${r.reason}).`);
  } catch (err) {
    console.warn('No se pudo copiar desde la base anterior:', err.message);
  } finally {
    await old.end().catch(() => {});
  }
}
if (cfg.businessName) {
  const s = await getSettings(db);
  if (s.business_name === 'Viajes Privados') await updateSettings(db, { business_name: cfg.businessName });
}

const app = createApp({ db, cfg });
const { deps } = app.locals;

// Las retenciones vencidas se liberan al consultar la agenda o reservar (no hace falta un
// proceso periódico: así la base de datos puede dormirse cuando no hay uso y no gasta horas gratis).

app.listen(cfg.port, () => {
  const mode = (on, real) => (on ? 'DEMOSTRACIÓN' : real);
  console.log(`Reservas escuchando en ${cfg.publicUrl} (APP_ENV=${cfg.appEnv})`);
  console.log(`  Mapas:    ${mode(cfg.demo.maps, cfg.maps.provider === 'google' ? 'Google Maps' : 'OpenStreetMap')}`);
  console.log(`  Pagos:    ${mode(cfg.demo.payments, cfg.mercadopago.accessToken.startsWith('TEST-') ? 'Mercado Pago (credenciales de prueba)' : 'Mercado Pago')}`);
  console.log(`  Mensajes: ${mode(cfg.demo.messaging, 'WhatsApp Cloud API')} [${deps.messenger.name}]`);
});
