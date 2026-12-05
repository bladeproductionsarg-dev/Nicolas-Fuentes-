// Utilidades compartidas por la página del pasajero y el panel del chofer.

export async function api(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    const err = new Error('No hay conexión. Revisá internet y probá de nuevo.');
    err.code = 'network';
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || 'Ocurrió un problema. Probá de nuevo.');
    Object.assign(err, data, { status: res.status, code: data.error });
    throw err;
  }
  return data;
}

/** Crea elementos: h('button', { class: 'x', onclick }, 'texto', otroNodo) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

/** replaceChildren que acepta listas anidadas e ignora null/false. */
export function fill(el, ...nodes) {
  el.replaceChildren(...nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false));
  return el;
}

export function money(n) {
  return '$' + Math.round(Number(n)).toLocaleString('es-AR');
}

export function kmLabel(km) {
  return `${Number(km).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
}

export function durationLabel(min) {
  if (min < 60) return `${min} minutos`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h} ${h === 1 ? 'hora' : 'horas'}${m ? ` y ${m} minutos` : ''}`;
}

const TZ = 'America/Argentina/Buenos_Aires';
export function longDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const s = new Intl.DateTimeFormat('es-AR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(y, m - 1, d, 12)));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
export function monthName(year, month) {
  const s = new Intl.DateTimeFormat('es-AR', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(year, month - 1, 15)));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
export function timeOf(iso) {
  return new Intl.DateTimeFormat('es-AR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function demoBanner(demo) {
  if (!demo?.any) return null;
  const parts = [];
  if (demo.payments) parts.push('pagos');
  if (demo.maps) parts.push('direcciones');
  if (demo.messaging) parts.push('mensajes');
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}` : parts[0];
  return h('div', { class: 'demo-banner', role: 'note' }, `Modo demostración: ${list} simulados. No se cobra dinero real.`);
}

const ICONS = {
  phone: '<path d="M6.6 3.5h2.6l1.3 3.6-1.8 1.2a10 10 0 0 0 4.9 4.9l1.2-1.8 3.6 1.3v2.6a1.7 1.7 0 0 1-1.8 1.7A13.6 13.6 0 0 1 4.9 5.3a1.7 1.7 0 0 1 1.7-1.8z"/>',
  map: '<path d="M10 17.5s5.5-5 5.5-9.2a5.5 5.5 0 0 0-11 0c0 4.2 5.5 9.2 5.5 9.2z"/><circle cx="10" cy="8.3" r="2"/>',
  chat: '<path d="M4 15.5 5 12.6A6.5 6.5 0 1 1 7.4 15l-3.4.5z"/>',
  left: '<path d="M12.5 4.5 7 10l5.5 5.5"/>',
  right: '<path d="M7.5 4.5 13 10l-5.5 5.5"/>',
  music: '<path d="M7.5 14.5V5l8-1.5v9.5"/><circle cx="5.5" cy="14.5" r="2"/><circle cx="13.5" cy="13" r="2"/>',
  people: '<circle cx="7.5" cy="6.5" r="2.5"/><path d="M2.5 16c.4-2.8 2.4-4.5 5-4.5s4.6 1.7 5 4.5"/><circle cx="14" cy="7.5" r="2"/><path d="M13.5 11.6c2 .1 3.6 1.5 4 3.9"/>',
};
/** Ícono SVG de trazo, decorativo. */
export function icon(name) {
  const span = document.createElement('span');
  span.setAttribute('aria-hidden', 'true');
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg class="icon-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}

/** Reinicia una animación CSS agregando la clase de nuevo. */
export function animate(el, cls) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

/** Ícono de confirmación con trazo animado. */
export function checkIcon() {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = '<svg class="check-anim" viewBox="0 0 56 56" width="100%" height="100%"><circle class="disc" cx="28" cy="28" r="26"/><circle class="ring" cx="28" cy="28" r="26" transform="rotate(-90 28 28)"/><path d="M17.5 28.5l7 7 14-15"/></svg>';
  return span;
}

/**
 * Campo de dirección con sugerencias (patrón combobox accesible).
 * onPick(place|null) se llama al elegir o al borrar la elección.
 */
const suggestionCache = new Map();

export function addressField({ id, label, hint, value, onPick, placeholder }) {
  let session = uuid();
  let items = [];
  let active = -1;
  let timer = null;
  let picked = value?.id ? value : null;
  let inflight = null;

  const listId = `${id}-lista`;
  const errId = `${id}-error`;
  const input = h('input', {
    type: 'text', id, autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list',
    'aria-expanded': 'false', 'aria-controls': listId, 'aria-describedby': `${id}-hint ${errId}`,
    placeholder: placeholder || 'Calle y número, localidad', value: value?.text || '',
  });
  const list = h('ul', { class: 'combo-list', id: listId, role: 'listbox', hidden: true, 'aria-label': `Sugerencias para ${label}` });
  const status = h('p', { class: 'visually-hidden', 'aria-live': 'polite' });
  const searching = h('p', { class: 'combo-loading', hidden: true }, h('span', { class: 'dot-spin', 'aria-hidden': 'true' }), 'Buscando direcciones…');
  const error = h('p', { class: 'field-error', id: errId, hidden: true });
  const pickedBox = h('div', { class: 'picked', hidden: true });
  const combo = h('div', { class: 'combo' }, input, searching, list);
  const root = h('div', { class: 'field' },
    h('label', { for: id }, label),
    h('p', { class: 'hint', id: `${id}-hint` }, hint || 'Escribí calle y número (y la localidad si no aparece, por ejemplo: San Martín 100, Morón) y elegí la dirección de la lista.'),
    combo, pickedBox, status, error);

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function render() {
    list.replaceChildren(...items.map((it, i) => h('li', {
      id: `${id}-op-${i}`, role: 'option', 'aria-selected': i === active ? 'true' : 'false',
      onmousedown: (e) => { e.preventDefault(); choose(i); },
    }, h('span', { class: 'main' }, it.main), h('span', { class: 'sec' }, it.secondary))));
    list.hidden = items.length === 0;
    input.setAttribute('aria-expanded', items.length ? 'true' : 'false');
    if (active >= 0) input.setAttribute('aria-activedescendant', `${id}-op-${active}`);
  }
  function showPicked() {
    if (!picked) { pickedBox.hidden = true; combo.hidden = false; return; }
    combo.hidden = true;
    pickedBox.hidden = false;
    pickedBox.replaceChildren(
      h('span', { class: 'txt' }, picked.text),
      h('button', { type: 'button', class: 'btn-small', onclick: () => { picked = null; onPick(null); showPicked(); input.focus(); input.select(); } }, 'Cambiar'),
    );
  }
  function choose(i) {
    const it = items[i];
    if (!it) return;
    picked = { id: it.id, text: `${it.main}, ${it.secondary}`, session };
    input.value = picked.text;
    items = [];
    close();
    setError(null);
    onPick(picked);
    showPicked();
    session = uuid();
    pickedBox.querySelector('button')?.focus();
  }
  async function search() {
    const q = input.value.trim();
    inflight?.abort();
    if (q.length < 3) { items = []; searching.hidden = true; render(); return; }
    const key = q.toLowerCase().replace(/\s+/g, ' ');
    let suggestions = suggestionCache.get(key);
    try {
      if (!suggestions) {
        searching.hidden = false;
        inflight = new AbortController();
        ({ suggestions } = await api(`/api/places?q=${encodeURIComponent(q)}&session=${session}`, { signal: inflight.signal }));
        if (suggestions.length) suggestionCache.set(key, suggestions);
      }
      if (input.value.trim() !== q) return;
      searching.hidden = true;
      items = suggestions;
      active = -1;
      render();
      status.textContent = items.length ? `${items.length} sugerencias. Usá las flechas para elegir.` : 'No hay sugerencias. Revisá cómo está escrita la dirección.';
      if (!items.length) setError('No encontramos esa dirección. Probá escribir calle y número, y la localidad.');
      else setError(null);
    } catch (e) {
      if (e?.name === 'AbortError') return;
      searching.hidden = true;
      setError(e.message);
    }
  }
  function setError(msg) {
    error.hidden = !msg;
    error.textContent = msg || '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }

  input.addEventListener('input', () => {
    if (picked) { picked = null; onPick(null); }
    clearTimeout(timer);
    const q = input.value.trim();
    // Si ya está en memoria se muestra al instante; si no, se espera a que deje de tipear un momento.
    timer = setTimeout(search, suggestionCache.has(q.toLowerCase().replace(/\s+/g, ' ')) ? 0 : 250);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && items.length) { active = (active + 1) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && items.length) { active = (active - 1 + items.length) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) { choose(active); e.preventDefault(); }
    else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));

  showPicked();
  return {
    el: root,
    setError: (msg) => { setError(msg); if (msg && picked) { picked = null; onPick(null); showPicked(); } },
    focus: () => (picked ? pickedBox.querySelector('button') : input).focus(),
    get value() { return picked; },
  };
}

// ───────── Mapa del recorrido (Leaflet + OpenStreetMap, cargado solo cuando hace falta) ─────────
let leafletLoading = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (window.__pages) return Promise.resolve(null); // vista previa sin servidor: sin mapa
  leafletLoading ||= new Promise((resolve) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/vendor/leaflet/leaflet.css';
    document.head.append(css);
    const js = document.createElement('script');
    js.src = '/vendor/leaflet/leaflet.js';
    js.onload = () => resolve(window.L || null);
    js.onerror = () => resolve(null);
    document.head.append(js);
  });
  return leafletLoading;
}

/** Mapa con el punto de partida, el destino y el recorrido por calles. */
export function routeMap(el) {
  let map = null;
  let L = null;
  const points = { origin: null, dest: null };
  const layers = { origin: null, dest: null, path: null };
  let pathData = null;
  const STYLE = {
    origin: { radius: 9, color: '#ffffff', weight: 3, fillColor: '#26313d', fillOpacity: 1 },
    dest: { radius: 9, color: '#ffffff', weight: 3, fillColor: '#3b5b7a', fillOpacity: 1 },
  };

  // El mapa se va bajando en segundo plano mientras la persona escribe las direcciones.
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 600));
  idle(() => loadLeaflet());

  let creating = null;
  // Una sola creación aunque se pidan varios puntos a la vez (al volver a esta pantalla).
  function ensure() {
    creating ||= create();
    return creating;
  }
  async function create() {
    L = await loadLeaflet();
    if (!L) return null;
    el.hidden = false;
    map = L.map(el, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, dragging: !L.Browser.mobile, tap: false, keyboard: false });
    map.attributionControl.setPrefix('Leaflet');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
    map.setView([-34.61, -58.44], 11);
    return map;
  }

  function fit() {
    if (!map) return;
    const pts = [points.origin, points.dest].filter(Boolean);
    if (pathData?.length > 1) map.fitBounds(L.latLngBounds(pathData), { padding: [28, 28], animate: true });
    else if (pts.length === 2) map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], animate: true });
    else if (pts.length === 1) map.setView(pts[0], 15, { animate: true });
  }

  function describe() {
    const parts = [];
    if (points.origin) parts.push('punto de partida marcado');
    if (points.dest) parts.push('destino marcado');
    if (pathData) parts.push('con el recorrido por calles');
    el.setAttribute('aria-label', `Mapa del recorrido: ${parts.join(', ') || 'sin direcciones'}`);
  }

  return {
    async setPoint(which, latlng, label) {
      points[which] = latlng || null;
      if (!latlng && !map) return;
      if (!(await ensure())) return;
      if (layers[which]) { layers[which].remove(); layers[which] = null; }
      if (latlng) {
        layers[which] = L.circleMarker(latlng, STYLE[which]).addTo(map)
          .bindTooltip(label || '', { permanent: true, direction: 'top', offset: [0, -10], className: `map-label map-label-${which}` });
      }
      fit();
      describe();
    },
    async setPath(path) {
      pathData = Array.isArray(path) && path.length > 1 ? path : null;
      if (!map && !pathData) return;
      if (!(await ensure())) return;
      if (layers.path) { layers.path.remove(); layers.path = null; }
      if (pathData) layers.path = L.polyline(pathData, { color: '#26313d', weight: 5, opacity: 0.85, lineCap: 'round' }).addTo(map);
      fit();
      describe();
    },
  };
}
