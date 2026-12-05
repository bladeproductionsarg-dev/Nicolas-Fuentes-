// Tramos que Nicolas marca en mal estado (pozos, lomas de burro, calzada deteriorada).
//
// Un camino "pasa por" un tramo marcado si recorre buena parte de esa cuadra en la misma dirección
// de la calle: cruzarla en una esquina no cuenta. Se usa la geometría del recorrido que da el mapa.
// La falta de marcas no significa que una calle esté en buen estado: solo refleja lo que Nicolas anotó.

export const KIND_LABELS = {
  pozos: 'pozos',
  lomas: 'muchas lomas de burro',
  calzada: 'calzada deteriorada',
  otro: 'mal estado',
};

const TOLERANCE_M = 25; // distancia máxima del recorrido a la cuadra marcada
const MAX_ANGLE = Math.cos((35 * Math.PI) / 180); // hasta 35° de diferencia con la dirección de la calle

/** Proyección local en metros alrededor de un punto (suficiente para distancias de pocos km). */
function projector(ref) {
  const k = Math.cos((ref.lat * Math.PI) / 180);
  return ([lat, lng]) => [(lng - ref.lng) * 111320 * k, (lat - ref.lat) * 110540];
}

function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Metros del recorrido que van por la cuadra marcada (en la dirección de la calle). */
export function overlapMeters(coords, report) {
  const ref = { lat: report.from_lat, lng: report.from_lng };
  const P = projector(ref);
  const a = P([report.from_lat, report.from_lng]);
  const b = P([report.to_lat, report.to_lng]);
  const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (segLen < 1) return 0;
  const ux = (b[0] - a[0]) / segLen;
  const uy = (b[1] - a[1]) / segLen;
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const p = P(coords[i - 1]);
    const q = P(coords[i]);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 0.5) continue;
    // Solo los tramos del recorrido paralelos a la calle marcada.
    if (Math.abs(((q[0] - p[0]) * ux + (q[1] - p[1]) * uy) / len) < MAX_ANGLE) continue;
    const steps = Math.max(1, Math.ceil(len / 5));
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps;
      const m = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      if (distToSegment(m, a, b) <= TOLERANCE_M) total += len / steps;
    }
  }
  return total;
}

/** Tramos marcados que atraviesa un recorrido: [{ id, label, kind, kindLabel, note, since }]. */
export function roadHits(coords, reports) {
  if (!coords?.length || !reports.length) return [];
  return reports
    .filter((r) => {
      const P = projector({ lat: r.from_lat, lng: r.from_lng });
      const [x, y] = P([r.to_lat, r.to_lng]);
      const segLen = Math.hypot(x, y);
      return overlapMeters(coords, r) >= Math.min(segLen * 0.5, 60);
    })
    .map((r) => ({ id: r.id, label: r.label, kind: r.kind, kindLabel: KIND_LABELS[r.kind], note: r.note || null, since: r.created_at }));
}

export async function activeReports(db) {
  const { rows } = await db.query('SELECT * FROM road_reports WHERE resolved_at IS NULL ORDER BY created_at DESC');
  return rows;
}
