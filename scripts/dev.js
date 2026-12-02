// Arranque local sin instalar nada más: si no hay DATABASE_URL, levanta un PostgreSQL embebido
// con los datos en ./.data/postgres (persisten entre arranques) y después inicia la app.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

if (fs.existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));

if (!process.env.DATABASE_URL) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dataDir = process.env.DEV_PG_DIR || path.join(root, '.data', 'postgres');
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  const port = Number(process.env.DEV_PG_PORT || 54320);
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'reservas', password: 'reservas', port, persistent: true, onLog: () => {} });
  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  try { await pg.createDatabase('reservas'); } catch { /* ya existe */ }
  process.env.DATABASE_URL = `postgres://reservas:reservas@localhost:${port}/reservas`;
  const stop = async () => { await pg.stop().catch(() => {}); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(`PostgreSQL local en ${dataDir}`);
}

await import('../src/server.js');
