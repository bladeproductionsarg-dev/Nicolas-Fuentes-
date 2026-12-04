// Enlaces de navegación. Waze: enlaces HTTPS oficiales (https://waze.com/ul), que abren la app si está
// instalada y, si no, Waze en el navegador. Documentación: https://developers.google.com/waze/deeplinks

/**
 * Con coordenadas navega directo (ll + navigate=yes). Si solo hay una dirección escrita, abre la búsqueda (q)
 * sin arrancar la navegación, para revisar el lugar antes de salir.
 * avoid_tolls: true/false. avoid_trails: avoid_all (evita calles sin pavimentar) o allow.
 */
export function wazeUrl({ lat, lng, label, avoidTolls = false, avoidUnpaved = true }) {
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
  return `https://waze.com/ul?${p}`;
}

const placeOf = (lat, lng, label) => (Number.isFinite(lat) && Number.isFinite(lng) ? `${lat},${lng}` : label);

/** Google Maps (alternativa): hasta un punto desde donde está el chofer, o de un punto a otro. */
export function googleUrl(to, from = null) {
  const q = new URLSearchParams({ api: '1', travelmode: 'driving', destination: placeOf(to.lat, to.lng, to.label) });
  if (from) q.set('origin', placeOf(from.lat, from.lng, from.label));
  return `https://www.google.com/maps/dir/?${q}`;
}
