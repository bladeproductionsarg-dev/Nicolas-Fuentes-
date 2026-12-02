// Utilidades compartidas por la página del pasajero y el panel del chofer.

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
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
  if (demo.payments) parts.push('pagos simulados');
  if (demo.maps) parts.push('direcciones y distancias de ejemplo');
  if (demo.messaging) parts.push('mensajes simulados');
  return h('div', { class: 'demo-banner', role: 'note' }, `MODO DEMOSTRACIÓN · ${parts.join(' · ')} · no se cobra dinero real`);
}

/**
 * Campo de dirección con sugerencias (patrón combobox accesible).
 * onPick(place|null) se llama al elegir o al borrar la elección.
 */
export function addressField({ id, label, hint, value, onPick, placeholder }) {
  let session = uuid();
  let items = [];
  let active = -1;
  let timer = null;
  let picked = value?.id ? value : null;

  const listId = `${id}-lista`;
  const errId = `${id}-error`;
  const input = h('input', {
    type: 'text', id, autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list',
    'aria-expanded': 'false', 'aria-controls': listId, 'aria-describedby': `${id}-hint ${errId}`,
    placeholder: placeholder || 'Calle y número, localidad', value: value?.text || '',
  });
  const list = h('ul', { class: 'combo-list', id: listId, role: 'listbox', hidden: true, 'aria-label': `Sugerencias para ${label}` });
  const status = h('p', { class: 'visually-hidden', 'aria-live': 'polite' });
  const error = h('p', { class: 'field-error', id: errId, hidden: true });
  const pickedBox = h('div', { class: 'picked', hidden: true });
  const combo = h('div', { class: 'combo' }, input, list);
  const root = h('div', { class: 'field' },
    h('label', { for: id }, label),
    h('p', { class: 'hint', id: `${id}-hint` }, hint || 'Escribí la calle y el número, y elegí la dirección correcta de la lista.'),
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
      h('span', { class: 'txt' }, '✓ ', picked.text),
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
    if (q.length < 3) { items = []; render(); return; }
    try {
      const { suggestions } = await api(`/api/places?q=${encodeURIComponent(q)}&session=${session}`);
      if (input.value.trim() !== q) return;
      items = suggestions;
      active = -1;
      render();
      status.textContent = items.length ? `${items.length} sugerencias. Usá las flechas para elegir.` : 'No hay sugerencias. Revisá cómo está escrita la dirección.';
      if (!items.length) setError('No encontramos esa dirección. Probá escribir calle y número, y la localidad.');
      else setError(null);
    } catch (e) {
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
    timer = setTimeout(search, 300);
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
