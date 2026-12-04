import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// numeric → Number (importes y km caben sin pérdida en un double)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

const here = path.dirname(fileURLToPath(import.meta.url));

export function createPool(databaseUrl) {
  const ssl = /sslmode=require|neon\.tech/.test(databaseUrl) || process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: false }
    : undefined;
  // Neon agrega sslmode y channel_binding a su dirección: el cifrado se configura acá (ssl) y el cliente
  // negocia el resto solo, así que se quitan para evitar avisos y opciones que el cliente no reconoce.
  let connectionString = databaseUrl.replace(/([?&])channel_binding=[^&]*&?/, '$1');
  if (ssl) connectionString = connectionString.replace(/([?&])sslmode=[^&]*&?/, '$1');
  connectionString = connectionString.replace(/[?&]$/, '');
  const pool = new pg.Pool({ connectionString, ssl, max: 10 });
  // Un error en una conexión inactiva (p. ej. reinicio de la base) no debe tirar abajo el servidor.
  pool.on('error', (err) => console.warn('PostgreSQL:', err.message));
  return pool;
}

/** Ejecuta fn dentro de una transacción. */
export async function tx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function migrate(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const dir = path.join(here, 'migrations');
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const done = await pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
    if (done.rowCount) continue;
    const sql = await fs.readFile(path.join(dir, file), 'utf8');
    await tx(pool, async (c) => {
      await c.query(sql);
      await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    });
  }
}

export const EXCLUSION_VIOLATION = '23P01';
