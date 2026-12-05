// Datos extra de la reserva: cantidad de pasajeros y playlist de música para el viaje.
import { AppError } from './errors.js';

/** Cantidad de pasajeros: entero entre 1 y el máximo del auto. */
export function parsePassengers(value, max, { required = true } = {}) {
  if ((value === undefined || value === null || value === '') && !required) return 1;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new AppError(400, 'passengers', 'Elegí cuántos pasajeros viajan.', { field: 'passengers' });
  }
  if (n > max) {
    throw new AppError(400, 'passengers', `En el auto entran hasta ${max} pasajeros. Si son más, consultá al chofer.`, { field: 'passengers' });
  }
  return n;
}

// Servicios de música aceptados (dominio → nombre que ve el chofer).
const SERVICES = [
  [/(^|\.)spotify\.com$|^spotify\.link$/, 'Spotify'],
  [/^music\.youtube\.com$/, 'YouTube Music'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'YouTube'],
  [/^music\.apple\.com$/, 'Apple Music'],
  [/(^|\.)deezer\.com$|^deezer\.page\.link$|^link\.deezer\.com$/, 'Deezer'],
  [/(^|\.)soundcloud\.com$|^on\.soundcloud\.com$/, 'SoundCloud'],
  [/(^|\.)tidal\.com$/, 'Tidal'],
  [/^music\.amazon\.(com|com\.ar|com\.br|es)$/, 'Amazon Music'],
];

/** Nombre del servicio de un link de música, o null si no es de un servicio conocido. */
export function playlistService(url) {
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  return SERVICES.find(([re]) => re.test(host))?.[1] ?? null;
}

/**
 * Link de playlist opcional. Se acepta lo que se copia con "Compartir" en la app de música
 * (con o sin https://, aunque venga con texto alrededor). Devuelve la URL limpia o null.
 */
export function parsePlaylist(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const found = raw.match(/https?:\/\/\S+/i)?.[0] ?? raw.split(/\s+/).find((w) => /\.[a-z]{2,}\//i.test(w)) ?? raw;
  const candidate = /^https?:\/\//i.test(found) ? found : `https://${found}`;
  let url;
  try { url = new URL(candidate); } catch { url = null; }
  if (!url || url.protocol !== 'https:' && url.protocol !== 'http:' || !playlistService(url.href)) {
    throw new AppError(400, 'playlist', 'Pegá el link de una playlist de Spotify, YouTube, Apple Music, Deezer, SoundCloud, Tidal o Amazon Music.', { field: 'playlist' });
  }
  url.protocol = 'https:';
  const href = url.href;
  if (href.length > 500) throw new AppError(400, 'playlist', 'El link de la playlist es demasiado largo.', { field: 'playlist' });
  return href;
}
