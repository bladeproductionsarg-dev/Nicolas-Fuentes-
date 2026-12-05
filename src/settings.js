export async function getSettings(db) {
  const { rows } = await db.query('SELECT * FROM settings WHERE id = 1');
  return rows[0];
}

export async function getWeeklyHours(db) {
  const { rows } = await db.query(
    `SELECT id, weekday, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS end
       FROM weekly_hours ORDER BY weekday, start_time`,
  );
  return rows;
}

const EDITABLE = {
  business_name: (v) => typeof v === 'string' && v.trim().length >= 2 && v.trim().length <= 80,
  business_phone: (v) => v === null || (typeof v === 'string' && v.length <= 30),
  driver_phone: (v) => v === null || (typeof v === 'string' && /^\d{10,15}$/.test(v)),
  rate_per_km: (v) => Number.isFinite(v) && v > 0 && v < 1e7,
  margin_min: (v) => Number.isInteger(v) && v >= 0 && v <= 240,
  pickup_avoid_tolls: (v) => typeof v === 'boolean',
  avoid_unpaved: (v) => typeof v === 'boolean',
  buffer_pct: (v) => Number.isInteger(v) && v >= 0 && v <= 200,
  buffer_min: (v) => Number.isInteger(v) && v >= 0 && v <= 60,
  slot_step_min: (v) => [15, 20, 30, 60].includes(v),
  min_notice_min: (v) => Number.isInteger(v) && v >= 0 && v <= 7 * 24 * 60,
  hold_min: (v) => Number.isInteger(v) && v >= 5 && v <= 60,
  horizon_days: (v) => Number.isInteger(v) && v >= 1 && v <= 365,
  max_passengers: (v) => Number.isInteger(v) && v >= 1 && v <= 20,
};

export async function updateSettings(db, patch) {
  const sets = [];
  const values = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in EDITABLE)) continue;
    if (!EDITABLE[key](value)) {
      const err = new Error(`Valor inválido para ${key}`);
      err.status = 400;
      err.field = key;
      throw err;
    }
    values.push(typeof value === 'string' ? value.trim() : value);
    sets.push(`${key} = $${values.length}`);
  }
  if (!sets.length) return getSettings(db);
  await db.query(`UPDATE settings SET ${sets.join(', ')}, updated_at = now() WHERE id = 1`, values);
  return getSettings(db);
}
