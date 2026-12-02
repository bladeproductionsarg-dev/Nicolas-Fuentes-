import { loadConfig, validateConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { createApp } from './app.js';
import { getSettings, updateSettings } from './settings.js';

const cfg = loadConfig();
const missing = validateConfig(cfg);
if (missing.length) {
  console.error(`Faltan variables de entorno para APP_ENV=${cfg.appEnv}:\n  - ${missing.join('\n  - ')}`);
  process.exit(1);
}

const db = createPool(cfg.databaseUrl);
await migrate(db);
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
  console.log(`  Mapas:    ${mode(cfg.demo.maps, 'Google Maps')}`);
  console.log(`  Pagos:    ${mode(cfg.demo.payments, cfg.mercadopago.accessToken.startsWith('TEST-') ? 'Mercado Pago (credenciales de prueba)' : 'Mercado Pago')}`);
  console.log(`  Mensajes: ${mode(cfg.demo.messaging, 'WhatsApp Cloud API')} [${deps.messenger.name}]`);
});
