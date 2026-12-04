// Enlaces de navegación. Waze: enlaces HTTPS oficiales (https://www.waze.com/ul), que abren la app si está
// instalada y, si no, Waze en el navegador. Documentación: https://developers.google.com/waze/deeplinks

/**
 * Con coordenadas navega directo (ll + navigate=yes). Si solo hay una dirección escrita, abre la búsqueda (q)
 * sin arrancar la navegación, para revisar el lugar antes de salir.
 * avoid_tolls: true/false. avoid_trails: avoid_all (evita calles sin pavimentar) o allow.
 */
function wazeParams({ lat, lng, label, avoidTolls = false, avoidUnpaved = true }) {
  const p = new URLSearchParams();
  const exact = Number.isFinite(lat) && Number.isFinite(lng);
  if (exact) {
    p.set('ll', `${lat},${lng}`);
    p.set('navigate', 'yes');
  } else {
    p.set('q', label || '');
  }
  p.set('avoid_tolls', avoidTolls ? 'true' : 'false');
  p.set('avoid_trails', avoidUnpaved ? 'avoid_all' : 'allow');
  p.set('utm_source', 'viajes_privados');
  return p;
}

/** Enlace web oficial (abre la app si está instalada y el sistema lo permite; si no, Waze en el navegador). */
export function wazeUrl(o) {
  return `https://www.waze.com/ul?${wazeParams(o)}`;
}

/** Enlace directo a la app (waze://). Si la app no está instalada, no hace nada: por eso se usa con respaldo. */
export function wazeAppUrl(o) {
  return `waze://?${wazeParams(o)}`;
}

export const isIOS = (ua = globalThis.navigator?.userAgent || '', touch = globalThis.navigator?.maxTouchPoints || 0) =>
  /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1);

/**
 * Abre Waze desde un toque. En iPhone, los enlaces https a veces abren la web de Waze en lugar de la app
 * (por ejemplo, desde el panel agregado a la pantalla de inicio): ahí se abre la app con waze:// y, si en
 * 1,5 segundos no se abrió (no está instalada), se va a la web de Waze.
 */
export function openWaze(event, o, { win = globalThis.window, doc = globalThis.document } = {}) {
  if (!isIOS()) return; // Android y computadoras: el enlace https funciona tal cual.
  event?.preventDefault();
  let left = false;
  const onHide = () => { if (doc.hidden) left = true; };
  doc.addEventListener('visibilitychange', onHide);
  win.addEventListener('pagehide', () => { left = true; }, { once: true });
  win.location.href = wazeAppUrl(o);
  win.setTimeout(() => {
    doc.removeEventListener('visibilitychange', onHide);
    if (!left && !doc.hidden) win.location.href = wazeUrl(o);
  }, 1500);
}

const placeOf = (lat, lng, label) => (Number.isFinite(lat) && Number.isFinite(lng) ? `${lat},${lng}` : label);

/** Google Maps (alternativa): hasta un punto desde donde está el chofer, o de un punto a otro. */
export function googleUrl(to, from = null) {
  const q = new URLSearchParams({ api: '1', travelmode: 'driving', destination: placeOf(to.lat, to.lng, to.label) });
  if (from) q.set('origin', placeOf(from.lat, from.lng, from.label));
  return `https://www.google.com/maps/dir/?${q}`;
}
