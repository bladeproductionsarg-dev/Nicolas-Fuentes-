// Traspaso de la base de datos (por ejemplo, de la base gratuita de Render a Neon).
//
// Se ejecuta solo al arrancar si está configurada NEON_DATABASE_URL: crea las tablas en la base nueva,
// copia todas las filas de la base actual y deja una marca para no volver a copiar. Nunca pisa una base
// nueva que ya tenga reservas.

// Orden de copia: primero las tablas de las que dependen otras.
const ORDER = [
  'settings', 'weekly_hours', 'blocks', 'quotes', 'bookings', 'checkouts', 'payments', 'webhook_events',
  'notifications', 'demo_payments', 'push_subscriptions', 'oauth_states', 'toll_plazas', 'toll_booths',
  'toll_rates', 'road_reports',
];
const SKIP = new Set(['schema_migrations', 'db_copy_log']);

async function tablesOf(db) {
  const { rows } = await db.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  return rows.map((r) => r.table_name).filter((t) => !SKIP.has(t));
}

async function columnsOf(db, table) {
  const { rows } = await db.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER'
      ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.column_name);
}

const q = (name) => `"${name.replace(/"/g, '""')}"`;

/**
 * Copia todo de `source` a `target` (que ya tiene las tablas creadas por las migraciones).
 * Devuelve { copied: false, reason } si no hacía falta, o { copied: true, rows: { tabla: cantidad } }.
 */
export async function copyDatabase(source, target, { log = () => {} } = {}) {
  await target.query(`CREATE TABLE IF NOT EXISTS db_copy_log (copied_at timestamptz NOT NULL DEFAULT now(), rows jsonb NOT NULL)`);
  const { rowCount: done } = await target.query('SELECT 1 FROM db_copy_log LIMIT 1');
  if (done) return { copied: false, reason: 'ya_copiada' };
  const { rows: [{ n }] } = await target.query('SELECT count(*)::int AS n FROM bookings');
  if (n > 0) return { copied: false, reason: 'destino_con_reservas' };

  const srcTables = new Set(await tablesOf(source));
  const dstTables = await tablesOf(target);
  const tables = [...ORDER.filter((t) => srcTables.has(t) && dstTables.includes(t)),
    ...dstTables.filter((t) => srcTables.has(t) && !ORDER.includes(t)).sort()];

  const counts = {};
  const client = await target.connect();
  try {
    await client.query('BEGIN');
    // Se vacían las tablas de la base nueva (solo tienen los valores iniciales de las migraciones).
    await client.query(`TRUNCATE ${tables.map(q).join(', ')} RESTART IDENTITY CASCADE`);
    for (const table of tables) {
      const srcCols = new Set(await columnsOf(source, table));
      const cols = (await columnsOf(client, table)).filter((c) => srcCols.has(c));
      const list = cols.map(q).join(', ');
      counts[table] = 0;
      for (let offset = 0; ; offset += 500) {
        const { rows } = await source.query(`SELECT ${list} FROM ${q(table)} ORDER BY 1 LIMIT 500 OFFSET ${offset}`);
        if (!rows.length) break;
        await client.query(
          `INSERT INTO ${q(table)} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${q(table)}, $1::json)`,
          [JSON.stringify(rows)],
        );
        counts[table] += rows.length;
        if (rows.length < 500) break;
      }
      // Los contadores automáticos (ids) siguen desde el último valor copiado.
      for (const c of cols) {
        const { rows: [s] } = await client.query('SELECT pg_get_serial_sequence($1, $2) AS seq', [table, c]);
        if (s?.seq) {
          await client.query(`SELECT setval($1, COALESCE((SELECT max(${q(c)}) FROM ${q(table)}), 0) + 1, false)`, [s.seq]);
        }
      }
      log(`  ${table}: ${counts[table]}`);
    }
    await client.query('INSERT INTO db_copy_log (rows) VALUES ($1)', [JSON.stringify(counts)]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { copied: true, rows: counts };
}
