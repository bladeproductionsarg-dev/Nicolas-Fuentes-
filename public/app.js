// Página del pasajero: día → recorrido → horarios para ese recorrido → revisar y pagar → estado de la reserva.
// Los horarios que se ofrecen ya están calculados para el recorrido: el chofer llega a buscarlo a tiempo
// y después llega a su viaje siguiente.
import { setupTutorial, tutorialInvite } from './tutorial.js';
import { api, h, $, fill, animate, icon, checkIcon, routeMap, money, kmLabel, durationLabel, longDate, monthName, addressField, demoBanner } from './ui.js';

const KEY = 'reserva-v2';
const main = $('#contenido');
let config = null;
let state = load();
let pollTimer = null;

function load() {
  try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; }
}
function save() {
  try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch { /* sin almacenamiento */ }
}

// ───────────── navegación ─────────────
function go(step, { push = true } = {}) {
  clearTimeout(pollTimer);
  state.step = step;
  save();
  if (push) history.pushState({ step }, '', step === 'dia' ? '/' : `/?paso=${step}`);
  render();
}
window.addEventListener('popstate', (e) => {
  if (location.pathname.startsWith('/reserva/')) return renderStatus();
  go(e.state?.step || new URLSearchParams(location.search).get('paso') || 'dia', { push: false });
});

const hasRoute = () => Boolean(state.origin?.id && state.dest?.id);

function render() {
  clearTimeout(pollTimer);
  if (state.step === 'recorrido' && state.date) return renderRoute();
  if (state.step === 'horarios' && state.date && hasRoute()) return renderSlots();
  if (state.step === 'revisar' && state.quote && state.date && state.time) return renderReview();
  return renderDay();
}

function show(...nodes) {
  fill(main, ...nodes);
  animate(main, 'enter');
  const heading = main.querySelector('[data-focus]') || main.querySelector('h1, h2');
  if (heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}

function stepper(n) {
  const names = ['Día', 'Recorrido', 'Horario', 'Pago'];
  const list = h('ol', { class: 'stepper', 'aria-label': `Paso ${n} de ${names.length}` },
    names.map((name, i) => h('li', { class: i + 1 < n ? 'done' : '', 'aria-current': i + 1 === n ? 'step' : null }, name)));
  // La barra del paso actual se completa con una transición al entrar.
  requestAnimationFrame(() => requestAnimationFrame(() => list.children[n - 1]?.classList.add('current')));
  return list;
}

function chip(text, action, onClick) {
  return h('div', { class: 'chip' },
    h('span', {}, text),
    h('button', { type: 'button', class: 'btn-link', onclick: onClick }, action));
}
const dayChip = () => chip(longDate(state.date), 'Cambiar día', () => go('dia'));
const short = (label) => String(label || '').split(',')[0];

// ───────────── Paso 1: día ─────────────
async function renderDay() {
  const today = config.today;
  if (!state.month) state.month = today.slice(0, 7);
  if (state.date && state.date < today) { state.date = null; state.time = null; }

  const calBox = h('div', { class: 'card', id: 'calendario' }, h('p', {}, 'Cargando calendario…'));
  const next = h('div', { class: 'actions', id: 'seguir' });
  const live = h('p', { class: 'visually-hidden', 'aria-live': 'polite' });

  show(
    h('h1', {}, 'Reservá tu viaje'),
    stepper(1),
    h('h2', { 'data-focus': true }, '¿Qué día querés viajar?'),
    h('p', { class: 'lead' }, 'Elegí el día en el calendario. Después te mostramos los horarios en que te podemos buscar para tu recorrido.'),
    tutorialInvite(config),
    calBox, next, live,
  );

  const DAY_WORD = { available: 'hay lugar', full: 'completo', closed: 'sin servicio', past: 'ya pasó' };
  const MARK = { available: '●', full: '✕' };

  function paintDay(btn) {
    const selected = btn.dataset.date === state.date;
    btn.classList.toggle('selected', selected);
    btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
    btn.setAttribute('aria-label', `${longDate(btn.dataset.date)}: ${selected ? 'elegido, ' : ''}${DAY_WORD[btn.dataset.status]}`);
  }

  function drawNext(scroll) {
    if (!state.date) { next.replaceChildren(); return; }
    const target = hasRoute() ? 'horarios' : 'recorrido';
    next.replaceChildren(h('button', { type: 'button', class: 'btn-primary reveal', onclick: () => go(target) },
      hasRoute() ? `Ver horarios del ${longDate(state.date).toLowerCase()}` : `Seguir con el ${longDate(state.date).toLowerCase()}`));
    if (scroll) next.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function drawCalendar(direction) {
    const [y, m] = state.month.split('-').map(Number);
    let cal;
    try {
      cal = await api(`/api/calendar?month=${state.month}`);
    } catch (e) {
      calBox.replaceChildren(errorNotice(e.message, () => drawCalendar()));
      return;
    }
    const minMonth = today.slice(0, 7);
    const maxMonth = cal.lastDate.slice(0, 7);
    const shift = (delta) => {
      const d = new Date(Date.UTC(y, m - 1 + delta, 1));
      state.month = d.toISOString().slice(0, 7);
      save();
      drawCalendar(delta < 0 ? 'prev' : 'next').then(() => calBox.querySelector(delta < 0 ? '.cal-prev' : '.cal-next')?.focus());
    };
    const dows = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
    const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < offset; i++) cells.push(h('div', { 'aria-hidden': 'true' }));
    for (const d of cal.days) {
      const clickable = d.status === 'available';
      const btn = h('button', {
        type: 'button',
        class: `day ${d.status}${d.date === today ? ' today' : ''}`,
        'data-date': d.date,
        'data-status': d.status,
        disabled: !clickable,
        onclick: () => pickDay(d.date),
      }, h('span', { 'aria-hidden': 'true' }, Number(d.date.slice(8))), h('span', { class: 'mark', 'aria-hidden': 'true' }, MARK[d.status] || ''));
      paintDay(btn);
      cells.push(btn);
    }
    const grid = h('div', { class: `cal-grid${direction ? ` ${direction}` : ''}`, role: 'group', 'aria-label': `Días de ${monthName(y, m)}` },
      dows.map((d) => h('div', { class: 'cal-dow', 'aria-hidden': 'true' }, d)),
      cells);
    calBox.replaceChildren(
      h('div', { class: 'cal-head' },
        h('button', { type: 'button', class: 'cal-nav cal-prev', 'aria-label': 'Ver el mes anterior', disabled: state.month <= minMonth, onclick: () => shift(-1) }, icon('left')),
        h('h3', { 'aria-live': 'polite' }, monthName(y, m)),
        h('button', { type: 'button', class: 'cal-nav cal-next', 'aria-label': 'Ver el mes siguiente', disabled: state.month >= maxMonth, onclick: () => shift(1) }, icon('right'))),
      h('div', { class: 'cal-body' }, grid),
      h('ul', { class: 'legend' },
        h('li', {}, h('span', { class: 'swatch available', 'aria-hidden': 'true' }, '●'), 'Hay lugar'),
        h('li', {}, h('span', { class: 'swatch full', 'aria-hidden': 'true' }, '✕'), 'Completo'),
        h('li', {}, h('span', { class: 'swatch selected', 'aria-hidden': 'true' }), 'Día elegido')),
    );
  }

  function pickDay(date) {
    if (state.date !== date) {
      state.date = date;
      state.time = null; // la hora depende del día; las direcciones se conservan
      save();
    }
    calBox.querySelectorAll('.day[data-date]').forEach(paintDay);
    live.textContent = `Elegiste el ${longDate(date)}. Tocá Seguir.`;
    drawNext(true);
  }

  await drawCalendar();
  drawNext(false);
}

// ───────────── Paso 2: recorrido ─────────────
function renderRoute() {
  const mapBox = h('div', { class: 'route-map', hidden: true, role: 'img', 'aria-label': 'Mapa con los puntos elegidos' });
  const map = routeMap(mapBox);
  const errors = h('div', { 'aria-live': 'polite' });

  // Al elegir una dirección se marca en el mapa para que la persona confirme que es esa.
  async function locate(which, field, p) {
    if (!p) { map.setPoint(which, null); return; }
    try {
      const { place } = await api(`/api/places/resolve?id=${encodeURIComponent(p.id)}`);
      if (state[which]?.id !== p.id) return;
      state[which].point = [place.lat, place.lng];
      save();
      map.setPoint(which, state[which].point, which === 'origin' ? 'Te buscamos acá' : 'Destino');
    } catch (e) {
      field.setError(e.message);
    }
  }

  const origin = addressField({
    id: 'origen', label: '¿Dónde te buscamos?', value: state.origin,
    onPick: (p) => { state.origin = p; routeChanged(); locate('origin', origin, p); },
  });
  const dest = addressField({
    id: 'destino', label: '¿A dónde vas?', value: state.dest,
    onPick: (p) => { state.dest = p; routeChanged(); locate('dest', dest, p); },
  });

  // Si cambia una dirección, los horarios se vuelven a calcular; el día y los datos de contacto se conservan.
  function routeChanged() {
    state.quote = null;
    state.time = null;
    save();
    errors.replaceChildren();
  }

  function next() {
    let bad = false;
    if (!state.origin) { origin.setError('Escribí la dirección y elegila de la lista de sugerencias.'); bad = true; }
    if (!state.dest) { dest.setError('Escribí la dirección y elegila de la lista de sugerencias.'); bad = true; }
    if (bad) { (state.origin ? dest : origin).focus(); return; }
    go('horarios');
  }

  show(
    stepper(2),
    h('h2', { 'data-focus': true }, 'Indicá el recorrido'),
    dayChip(),
    h('div', { class: 'card' }, origin.el, dest.el),
    mapBox,
    errors,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn-primary', onclick: next }, 'Ver horarios disponibles'),
      h('button', { type: 'button', class: 'btn-link', onclick: () => go('dia') }, 'Volver para cambiar el día')),
  );
  if (state.origin?.point) map.setPoint('origin', state.origin.point, 'Te buscamos acá');
  if (state.dest?.point) map.setPoint('dest', state.dest.point, 'Destino');
}

// ───────────── Paso 3: camino (si hay dos) y horarios disponibles para ese camino ─────────────
async function renderSlots() {
  const routesBox = h('div', { 'aria-live': 'polite' });
  const body = h('div', { 'aria-live': 'polite' }, h('div', { class: 'card' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', { class: 'center' }, 'Calculando los caminos y horarios para tu recorrido…')));
  const mapBox = h('div', { class: 'route-map', hidden: true, role: 'img', 'aria-label': 'Mapa del recorrido' });
  const map = routeMap(mapBox);
  const next = h('div', { class: 'actions' });
  const live = h('p', { class: 'visually-hidden', 'aria-live': 'polite' });

  show(
    stepper(3),
    h('h2', { 'data-focus': true }, 'Horarios disponibles para este recorrido'),
    dayChip(),
    chip(`${short(state.origin.text)} → ${short(state.dest.text)}`, 'Cambiar direcciones', () => go('recorrido')),
    routesBox, body, next, live, mapBox,
  );

  let data;
  try {
    data = await api('/api/routes', {
      method: 'POST',
      body: { originId: state.origin.id, destinationId: state.dest.id, sessionToken: state.origin.session, date: state.date },
    });
  } catch (e) {
    if (e.field === 'origin' || e.field === 'destination') {
      body.replaceChildren(h('div', { class: 'notice warn', role: 'alert' }, h('strong', {}, 'Revisá las direcciones.'), h('p', {}, e.message)),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn-primary', onclick: () => go('recorrido') }, 'Corregir las direcciones')));
      return;
    }
    // Por ejemplo, si no se pudo calcular el manejo entre viajes: se ofrece reintentar antes de pagar.
    body.replaceChildren(errorNotice(e.message, () => renderSlots()));
    return;
  }
  if (state.step !== 'horarios') return;

  const options = data.options;
  const payable = (o) => !o.quote.tollPending;
  // Se conserva el camino elegido antes (por su nombre); si no, el más rápido que se pueda pagar.
  let current = options.find((o) => o.quote.routeLabel === state.routeLabel && payable(o)) || (options.length === 1 && payable(options[0]) ? options[0] : null);
  if (!current && options.filter(payable).length === 1 && options.some((o) => !payable(o))) current = options.find(payable);

  function optionCard(o) {
    const q = o.quote;
    const sel = current === o;
    const tollText = q.tollPending ? 'Peaje a confirmar' : q.toll ? `Con peaje (${money(q.toll)}${q.tollVaries ? ' o más en hora pico' : ''})` : 'Sin peaje';
    return h('button', {
      type: 'button', class: `route-option${sel ? ' selected' : ''}`, disabled: !payable(o), 'aria-pressed': sel ? 'true' : 'false',
      onclick: () => choose(o),
    },
    h('span', { class: 'ro-title' }, `${q.routeLabel || 'Camino'} · ${durationLabel(q.durationMin)}`),
    h('span', { class: 'ro-toll' }, tollText),
    h('span', { class: 'ro-price' }, q.tollPending ? `Viaje ${money(q.trip)} + peaje a confirmar` : `Total ${money(q.trip + q.toll)}`),
    q.tollPending ? h('span', { class: 'ro-note' }, 'Todavía no tenemos el importe de este peaje. Por ahora elegí el otro camino.') : null);
  }

  function drawRoutes() {
    if (options.length < 2) { routesBox.replaceChildren(); return; }
    routesBox.replaceChildren(h('div', { class: 'card' },
      h('h3', {}, '¿Por dónde querés ir?'),
      h('p', { class: 'hint' }, 'El precio es por kilómetro de cada camino. Si elegís autopista, se suma el peaje que se paga en el viaje.'),
      h('div', { class: 'route-options', role: 'group', 'aria-label': 'Caminos posibles' }, options.map(optionCard))));
  }

  function choose(o) {
    const prevTime = state.time;
    current = o;
    state.routeLabel = o.quote.routeLabel;
    drawRoutes();
    drawSlots(prevTime);
    body.querySelector('.card')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function paintSlot(btn) {
    const sel = btn.dataset.time === state.time;
    btn.classList.toggle('selected', sel);
    btn.setAttribute('aria-pressed', sel ? 'true' : 'false');
    btn.setAttribute('aria-label', `${btn.dataset.time} h, llegás a destino ${btn.dataset.arrival} h${sel ? ', elegido' : ''}`);
    btn.querySelector('.st').textContent = sel ? 'Elegido' : `Llegás ${btn.dataset.arrival}`;
  }
  function drawNext(scroll) {
    if (!state.time || !current) { next.replaceChildren(); return; }
    next.replaceChildren(h('button', { type: 'button', class: 'btn-primary reveal', onclick: () => go('revisar') }, `Seguir con las ${state.time} h`));
    if (scroll) next.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** Horarios del camino elegido. Si la hora que había elegido ya no entra, se ofrece la más cercana. */
  function drawSlots(prevTime) {
    if (!options.some(payable)) {
      // Ningún camino se puede pagar todavía (peaje sin importe cargado): se explica qué hacer.
      const phone = config.businessPhone;
      body.replaceChildren(h('div', { class: 'notice warn', role: 'alert' },
        h('strong', {}, 'Todavía no podemos cobrar este recorrido por internet.'),
        h('p', {}, 'El camino pasa por un peaje cuyo importe el chofer todavía no cargó, y no encontramos otro camino sin peaje.'),
        phone
          ? h('p', {}, 'Para reservar, comunicate con el chofer: ', h('a', { href: `tel:${phone.replace(/[^\d+]/g, '')}` }, phone), '.')
          : h('p', {}, 'Probá de nuevo más tarde o elegí otra dirección.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn-block', onclick: () => go('recorrido') }, 'Cambiar direcciones'))));
      next.replaceChildren();
      return;
    }
    if (!current) {
      body.replaceChildren(h('p', { class: 'hint center' }, 'Elegí un camino para ver los horarios.'));
      next.replaceChildren();
      return;
    }
    const q = current.quote;
    const av = current.availability;
    state.quote = q;
    state.origin.point = q.originPoint;
    state.dest.point = q.destinationPoint;
    const notes = [];
    if (prevTime && !av.slots.some((s) => s.time === prevTime)) {
      state.time = null;
      const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      const nearest = av.slots.slice().sort((x, y) => Math.abs(toMin(x.time) - toMin(prevTime)) - Math.abs(toMin(y.time) - toMin(prevTime)))[0];
      notes.push(h('div', { class: 'notice warn', role: 'status' },
        h('strong', {}, `Las ${prevTime} h no entran ${(q.routeLabel || 'por este camino').toLowerCase()}.`),
        nearest ? h('p', {}, `El horario más cercano es las ${nearest.time} h.`) : h('p', {}, 'Ese día no hay otros horarios para este camino.'),
        nearest ? h('button', { type: 'button', onclick: () => pick(nearest) }, `Elegir las ${nearest.time} h`) : null));
    } else if (prevTime) state.time = prevTime;
    save();

    map.setPoint('origin', q.originPoint, 'Te buscamos acá');
    map.setPoint('dest', q.destinationPoint, 'Destino');
    map.setPath(q.path);

    const summary = h('div', { class: 'card' },
      h('h3', {}, q.routeLabel ? `Tu viaje · ${q.routeLabel}` : 'Tu viaje'),
      h('dl', { class: 'summary' },
        row('Distancia por calles', kmLabel(q.distanceKm)),
        row('Duración estimada en auto', q.durationMin > q.driveMin
          ? `${durationLabel(q.driveMin)} (calculamos hasta ${durationLabel(q.durationMin)} por si hay tránsito)`
          : durationLabel(q.durationMin)),
        row('Viaje', `${money(q.trip)} (${kmLabel(q.distanceKm)} × ${money(q.ratePerKm)})`),
        row('Peajes', q.tolls.length ? q.tolls.map((t) => `${t.name}: ${t.amountLabel}`).join(' · ') : 'Sin peajes'),
        row('Total', money(q.trip + q.toll), 'total')));

    let slotsCard;
    if (av.slots.length) {
      const grid = h('div', { class: 'slots reveal', role: 'group', 'aria-label': 'Horarios en que te podemos buscar' },
        av.slots.map((s, i) => {
          const btn = h('button', {
            type: 'button', class: 'slot free', 'data-time': s.time, 'data-arrival': s.arrival,
            onclick: () => pick(s),
          }, h('span', {}, s.time), h('span', { class: 'st' }));
          btn.style.setProperty('--i', i);
          paintSlot(btn);
          return btn;
        }));
      slotsCard = h('div', { class: 'card reveal' },
        h('h3', {}, `¿A qué hora te buscamos el ${longDate(state.date).toLowerCase()}?`),
        h('p', { class: 'hint' }, 'Es la hora en que el chofer va a estar en tu dirección. Solo te mostramos los horarios que puede cumplir con este camino.'),
        grid);
    } else {
      slotsCard = h('div', { class: 'notice warn reveal', role: 'alert' },
        h('strong', {}, `El ${longDate(state.date).toLowerCase()} no hay horarios para este recorrido.`),
        av.next ? h('p', {}, 'El próximo horario en que te podemos buscar:') : h('p', {}, 'Elegí otro día en el calendario.'),
        h('div', { class: 'actions' },
          av.next ? h('button', {
            type: 'button', class: 'btn-primary',
            onclick: () => { state.date = av.next.date; state.time = av.next.time; state.month = av.next.date.slice(0, 7); save(); renderSlots(); },
          }, av.next.label) : null,
          h('button', { type: 'button', class: 'btn-block', onclick: () => go('dia') }, 'Elegir otro día')));
    }
    body.replaceChildren(...notes, slotsCard, summary);
    drawNext(false);
  }

  function pick(s) {
    state.time = s.time;
    state.slotTotal = s.total ?? null;
    save();
    body.querySelectorAll('.slot').forEach(paintSlot);
    body.querySelector('.notice.warn[role=status]')?.remove();
    live.textContent = `Elegiste las ${s.time}. Tocá Seguir.`;
    drawNext(true);
  }

  drawRoutes();
  drawSlots(state.time);
}

// ───────────── Paso 4: revisar y pagar ─────────────
function renderReview() {
  const q = state.quote;
  const errors = h('div', { 'aria-live': 'assertive' });
  const nameErr = h('p', { class: 'field-error', id: 'nombre-error', hidden: true });
  const phoneErr = h('p', { class: 'field-error', id: 'cel-error', hidden: true });
  const name = h('input', { type: 'text', id: 'nombre', autocomplete: 'name', value: state.name || '', 'aria-describedby': 'nombre-error', oninput: (e) => { state.name = e.target.value; save(); } });
  const phone = h('input', { type: 'tel', id: 'cel', autocomplete: 'tel-national', inputmode: 'tel', value: state.phone || '', 'aria-describedby': 'cel-hint cel-error', oninput: (e) => { state.phone = e.target.value; save(); } });
  // Cantidad de pasajeros: obligatoria, sin valor elegido de antemano.
  const maxPax = config.maxPassengers || 4;
  if (state.passengers > maxPax) state.passengers = null;
  const paxErr = h('p', { class: 'field-error', id: 'pax-error', hidden: true });
  const paxButtons = Array.from({ length: maxPax }, (_, k) => k + 1).map((n) => h('button', {
    type: 'button', class: 'pax', role: 'radio', 'aria-checked': state.passengers === n ? 'true' : 'false',
    'aria-label': n === 1 ? '1 pasajero' : `${n} pasajeros`,
    onclick: () => { state.passengers = n; save(); paintPax(); setErr(paxGroup, paxErr, null); },
  }, String(n)));
  const paxGroup = h('div', { class: 'pax-group', role: 'radiogroup', 'aria-labelledby': 'pax-label', 'aria-describedby': 'pax-hint pax-error' }, paxButtons);
  function paintPax() {
    paxButtons.forEach((b, k) => {
      const on = state.passengers === k + 1;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on || (!state.passengers && k === 0) ? 0 : -1;
    });
  }
  paintPax();
  paxGroup.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const n = Math.min(maxPax, Math.max(1, (state.passengers || 0) + d));
    paxButtons[n - 1].click();
    paxButtons[n - 1].focus();
  });
  // Playlist opcional: el link que se copia con "Compartir" en la app de música.
  const listErr = h('p', { class: 'field-error', id: 'lista-error', hidden: true });
  const playlist = h('input', {
    type: 'url', id: 'lista', inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: 'https://open.spotify.com/playlist/…', value: state.playlist || '', 'aria-describedby': 'lista-hint lista-error',
    oninput: (e) => { state.playlist = e.target.value; save(); setErr(playlist, listErr, null); },
  });
  const methods = config.paymentMethods;
  // Total a pagar = viaje + peajes del camino elegido (a la hora elegida). El servidor lo vuelve a calcular.
  let total = state.slotTotal ?? (q.trip + q.toll);
  const payLabel = () => `Pagar ${money(total)} y reservar`;
  const payBtn = h('button', { type: 'submit', class: 'btn-primary' }, payLabel());
  const phoneEcho = h('p', { class: 'phone-echo', 'aria-live': 'polite' });
  const echo = () => {
    const d = (state.phone || '').replace(/\D/g, '').replace(/^(54)?9?/, '').replace(/^0/, '');
    phoneEcho.textContent = d.length >= 10
      ? `Te vamos a confirmar el viaje a este celular: +54 9 ${d.slice(0, d.length - 8)} ${d.slice(-8, -4)}-${d.slice(-4)}. Revisá que esté bien antes de pagar.`
      : '';
  };
  phone.addEventListener('input', echo);
  echo();
  const tollRow = row('Peajes', q.tolls.length ? q.tolls.map((t) => `${t.name}: ${t.amountLabel}`).join(' · ') : 'Sin peajes');
  const totalRow = row('Total a pagar', money(total), 'total');
  api(`/api/quotes/${q.id}/price?time=${encodeURIComponent(state.time)}`).then((p) => {
    if (p.pending) {
      // El importe del peaje de este camino ya no está definido: se ofrece volver a elegir otro camino.
      payBtn.disabled = true;
      payBtn.textContent = 'Peaje a confirmar';
      errors.replaceChildren(h('div', { class: 'notice warn', role: 'alert' },
        h('strong', {}, 'Este camino tiene un peaje sin importe confirmado.'),
        h('p', {}, 'Todavía no se puede pagar por internet. Elegí el camino sin peaje o comunicate con el chofer.'),
        h('button', { type: 'button', class: 'btn-primary', onclick: () => go('horarios') }, 'Elegir otro camino')));
      return;
    }
    total = p.total;
    tollRow.querySelector('dd').textContent = p.tolls.length ? p.tolls.map((t) => `${t.name}: ${money(t.amount)}`).join(' · ') : 'Sin peajes';
    totalRow.querySelector('dd').textContent = money(total);
    if (!payBtn.disabled) payBtn.textContent = payLabel();
  }).catch(() => {});

  const setErr = (input, box, msg) => {
    box.hidden = !msg;
    box.textContent = msg || '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  };

  async function submit(e) {
    e.preventDefault();
    setErr(name, nameErr, null);
    setErr(phone, phoneErr, null);
    setErr(paxGroup, paxErr, null);
    setErr(playlist, listErr, null);
    errors.replaceChildren();
    if (!state.passengers) { setErr(paxGroup, paxErr, 'Elegí cuántos pasajeros viajan.'); paxButtons[0].focus(); return; }
    if ((state.name || '').trim().length < 2) { setErr(name, nameErr, 'Escribí tu nombre.'); name.focus(); return; }
    if ((state.phone || '').replace(/\D/g, '').length < 10) { setErr(phone, phoneErr, 'Escribí el celular con código de área. Por ejemplo: 11 2345 6789.'); phone.focus(); return; }
    payBtn.disabled = true;
    payBtn.textContent = 'Guardando tu horario…';
    try {
      // El servidor vuelve a verificar el viaje completo contra la agenda y retiene el turno.
      const data = await api('/api/bookings', {
        method: 'POST',
        body: {
          quoteId: q.id, date: state.date, time: state.time, name: state.name, phone: state.phone,
          passengers: state.passengers, playlist: (state.playlist || '').trim() || undefined, replace: state.booking || undefined,
        },
      });
      state.booking = { code: data.code, token: data.token };
      save();
      payBtn.textContent = 'Abriendo el pago…';
      location.href = data.checkoutUrl;
    } catch (err) {
      payBtn.disabled = false;
      payBtn.textContent = payLabel();
      if (err.field === 'name') { setErr(name, nameErr, err.message); name.focus(); return; }
      if (err.field === 'phone') { setErr(phone, phoneErr, err.message); phone.focus(); return; }
      if (err.field === 'passengers') { setErr(paxGroup, paxErr, err.message); paxButtons[0].focus(); return; }
      if (err.field === 'playlist') { setErr(playlist, listErr, err.message); playlist.focus(); return; }
      if (err.code === 'quote_expired' || err.code === 'quote_missing' || err.code === 'toll_pending') { go('horarios'); return; }
      if (err.code === 'not_available') {
        errors.replaceChildren(unavailableNotice(err));
        errors.querySelector('strong')?.scrollIntoView({ block: 'center' });
        return;
      }
      if (err.code === 'travel_unavailable') {
        errors.replaceChildren(errorNotice(err.message, () => payBtn.click()));
        return;
      }
      errors.replaceChildren(errorNotice(err.message));
    }
  }

  show(
    stepper(4),
    h('h2', { 'data-focus': true }, 'Revisá tu viaje'),
    h('div', { class: 'card' },
      h('dl', { class: 'summary' },
        row('Fecha', longDate(state.date), null, () => go('dia')),
        row('Te buscamos a las', `${state.time} h`, null, () => go('horarios')),
        row('Te buscamos en', q.origin, null, () => go('recorrido')),
        row('Vas a', q.destination, null, () => go('recorrido')),
        q.routeLabel ? row('Camino', q.routeLabel, null, () => go('horarios')) : null,
        row('Viaje', `${money(q.trip)} (${kmLabel(q.distanceKm)} × ${money(q.ratePerKm)})`),
        tollRow,
        totalRow)),
    h('form', { class: 'card', onsubmit: submit, novalidate: true },
      h('h3', { id: 'pax-label' }, '¿Cuántos pasajeros viajan?'),
      h('p', { class: 'hint', id: 'pax-hint' }, `Contándote a vos. En el auto entran hasta ${maxPax}.`),
      paxGroup, paxErr,
      h('h3', {}, 'Tus datos de contacto'),
      h('label', { for: 'nombre' }, 'Nombre y apellido'), name, nameErr,
      h('label', { for: 'cel' }, 'Celular'),
      h('p', { class: 'hint', id: 'cel-hint' }, `Con código de área, sin 0 ni 15. Ejemplo: 11 2345 6789.${!config.whatsapp ? ' El chofer lo usa para comunicarse con vos.' : ' Te avisamos por WhatsApp.'}`),
      phone, phoneErr, phoneEcho,
      h('h3', {}, 'Música para el viaje'),
      h('label', { for: 'lista' }, 'Link de tu playlist (opcional)'),
      h('p', { class: 'hint', id: 'lista-hint' }, 'En Spotify, YouTube Music, Apple Music u otra app, tocá "Compartir" en la playlist, copiá el link y pegalo acá. El chofer la pone durante el viaje.'),
      playlist, listErr,
      h('h3', {}, 'Pago'),
      h('p', {}, methods.length === 1 ? `Pagás con ${methods[0].label}.` : 'Medios de pago disponibles:'),
      methods.length > 1 ? h('ul', {}, methods.map((m) => h('li', {}, m.label))) : null,
      h('div', { class: 'notice info' }, `Al tocar el botón guardamos tu horario durante ${config.holdMin} minutos mientras pagás. La reserva queda confirmada cuando se acredita el pago.`),
      errors,
      h('div', { class: 'actions' },
        payBtn,
        h('button', { type: 'button', class: 'btn-link', onclick: () => go('horarios') }, 'Volver a los horarios'))),
  );
}

function row(label, value, cls, onChange) {
  return h('div', { class: `row${cls ? ` ${cls}` : ''}` },
    h('dt', {}, label),
    h('dd', {}, value),
    onChange ? h('button', { type: 'button', class: 'btn-link', onclick: onChange, 'aria-label': `Cambiar ${label.toLowerCase()}` }, 'Cambiar') : null);
}

function errorNotice(message, retry) {
  return h('div', { class: 'notice err', role: 'alert' },
    h('strong', {}, 'No pudimos completar este paso.'),
    h('p', {}, message),
    retry ? h('button', { type: 'button', onclick: retry }, 'Probar de nuevo') : null);
}

/** El turno se ocupó mientras la persona completaba sus datos: se ofrecen otros horarios del mismo recorrido. */
function unavailableNotice(err) {
  return h('div', { class: 'notice warn', role: 'alert' },
    h('strong', {}, 'Ese horario ya no está disponible.'),
    h('p', {}, `${err.message} Tus datos quedan guardados.`),
    err.suggestions?.length ? h('p', {}, 'Para el mismo recorrido te podemos buscar:') : h('p', {}, 'Elegí otro día u horario.'),
    h('div', { class: 'actions' },
      (err.suggestions || []).map((s) => h('button', {
        type: 'button', class: 'btn-block',
        onclick: () => {
          state.date = s.date; state.time = s.time; state.month = s.date.slice(0, 7); save();
          go('horarios');
        },
      }, s.label)),
      h('button', { type: 'button', class: 'btn-block', onclick: () => go('dia') }, 'Elegir otro día')));
}

// ───────────── Estado de la reserva ─────────────
async function renderStatus() {
  clearTimeout(pollTimer);
  const code = decodeURIComponent(location.pathname.split('/')[2] || '');
  const params = new URLSearchParams(location.search);
  const token = params.get('t');
  const returned = params.has('volvio') || params.has('payment_id') || params.has('collection_status') || params.has('status');
  let b;
  try {
    b = await api(`/api/bookings/${encodeURIComponent(code)}?t=${encodeURIComponent(token || '')}`);
  } catch (e) {
    show(h('h1', {}, 'No encontramos la reserva'), h('p', {}, e.message), h('a', { class: 'btn btn-primary', href: '/' }, 'Reservar un viaje'));
    return;
  }
  const sameAsState = state.booking?.code === b.code;
  const details = h('div', { class: 'card' },
    h('dl', { class: 'summary' },
      row('Código de reserva', b.code),
      row('Fecha', b.dateLabel),
      row('Te buscamos a las', `${b.time} h`),
      row('Te buscamos en', b.origin),
      row('Vas a', b.destination),
      b.routeLabel ? row('Camino', b.routeLabel) : null,
      b.distanceKm !== null ? row('Distancia', kmLabel(b.distanceKm)) : null,
      row('Viaje', b.tripLabel),
      row('Peajes', b.tollLabel || 'Sin peajes'),
      b.passengers ? row('Pasajeros', String(b.passengers)) : null,
      b.playlistUrl ? row('Música', h('a', { href: b.playlistUrl, target: '_blank', rel: 'noopener noreferrer' }, `Tu playlist de ${b.playlistService || 'música'}`)) : null,
      row('Celular para avisos', b.passengerPhoneLabel),
      row(b.status === 'confirmed' ? 'Total abonado' : 'Total a pagar', b.totalLabel, 'total')));
  // En demo no sale ningún mensaje real: se dice claramente.
  const demoNote = b.demoPayment || config.demo?.messaging
    ? h('p', { class: 'pill info demo-note' }, b.demoPayment ? 'Pago simulado · No se enviaron mensajes reales' : 'No se enviaron mensajes reales (WhatsApp todavía no está conectado)')
    : null; // en producción config.demo.messaging es false: no se muestra
  const contact = b.businessPhone ? h('p', {}, 'Consultas: ', h('a', { href: `tel:${b.businessPhone.replace(/[^\d+]/g, '')}` }, b.businessPhone)) : null;
  let keepPolling = false;
  let head;

  const retryBtn = (label) => h('button', { type: 'button', class: 'btn-primary', onclick: (e) => retry(e.currentTarget, b, token) }, label);
  const changeBtn = sameAsState ? h('button', { type: 'button', class: 'btn-block', onclick: () => { history.pushState({}, '', '/'); go('dia'); } }, 'Elegir otro día u horario') : h('a', { class: 'btn btn-block', href: '/' }, 'Hacer una reserva nueva');

  if (b.status === 'confirmed') {
    head = h('div', { class: 'card big-status' },
      checkIcon(),
      h('h1', { 'data-focus': true }, 'Tu viaje está reservado'),
      h('p', {}, 'Tu código de reserva es'),
      h('p', {}, h('span', { class: 'code' }, b.code)),
      h('p', {}, !config.whatsapp ? 'Guardá este código o esta página.' : 'Te mandamos la confirmación por WhatsApp al celular que ingresaste. Guardá este código.'),
      demoNote);
    if (sameAsState) { state = { month: state.month }; save(); }
  } else if (b.status === 'conflict') {
    head = h('div', { class: 'notice warn' },
      h('strong', { 'data-focus': true }, 'Recibimos tu pago, pero ese horario ya no está disponible'),
      h('p', {}, 'Otra persona reservó el mismo horario mientras se acreditaba tu pago. No hace falta que hagas nada: el chofer se va a comunicar con vos para ofrecerte otro horario o devolverte el dinero.'),
      h('p', {}, 'Tu código es ', h('strong', {}, b.code), '.'), contact);
  } else if (b.paymentStatus === 'pending') {
    keepPolling = true;
    head = h('div', { class: 'card big-status' },
      h('div', { class: 'spinner', 'aria-hidden': 'true' }),
      h('h1', { 'data-focus': true }, 'Esperando acreditación'),
      h('p', {}, 'Mercado Pago todavía está acreditando tu pago. Puede tardar unos minutos. No hace falta que pagues de nuevo.'),
      demoNote,
      h('p', {}, !config.whatsapp ? 'Esta página se actualiza sola cuando se acredita. Guardá el link para volver a verla.' : 'Podés cerrar esta página: cuando se acredite te avisamos por WhatsApp.'),
      b.holdExpiresLabel ? h('p', {}, h('strong', {}, `Tu horario está guardado hasta las ${b.holdExpiresLabel} h.`)) : null);
  } else if (b.status === 'hold' && returned && b.paymentStatus === 'none') {
    // Volvió de Mercado Pago pero el pago no llegó: o todavía se está acreditando, o no lo completó.
    keepPolling = true;
    head = h('div', {},
      h('div', { class: 'card big-status' },
        h('div', { class: 'spinner', 'aria-hidden': 'true' }),
        h('h1', { 'data-focus': true }, 'Todavía no recibimos tu pago'),
        h('p', {}, 'Si ya pagaste, esperá un momento: esta página se actualiza sola.'),
        h('p', {}, 'Si no llegaste a completar el pago, podés intentarlo de nuevo.'),
        b.holdExpiresLabel ? h('p', {}, h('strong', {}, `Tu horario está guardado hasta las ${b.holdExpiresLabel} h.`)) : null),
      h('div', { class: 'actions' }, retryBtn(`Pagar ${b.totalLabel}`), changeBtn));
  } else if (b.status === 'hold' && b.paymentStatus === 'rejected') {
    head = h('div', {},
      h('div', { class: 'notice err' },
        h('strong', { 'data-focus': true }, 'El pago no se pudo completar'),
        h('p', {}, 'No se cobró nada. Podés intentarlo de nuevo con la misma tarjeta o con otra: los datos del viaje ya están cargados.'),
        h('p', {}, h('strong', {}, `Tu horario sigue guardado hasta las ${b.holdExpiresLabel} h.`))),
      h('div', { class: 'actions' }, retryBtn(`Reintentar el pago de ${b.totalLabel}`), changeBtn));
  } else if (b.status === 'hold') {
    keepPolling = true;
    head = h('div', {},
      h('div', { class: 'notice info' },
        h('strong', { 'data-focus': true }, `Tu horario está guardado hasta las ${b.holdExpiresLabel} h`),
        h('p', {}, 'Falta completar el pago para confirmar el viaje.')),
      h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: b.checkoutUrl }, `Pagar ${b.totalLabel} y reservar`), changeBtn));
  } else if (b.status === 'expired') {
    head = h('div', {},
      h('div', { class: 'notice warn' },
        h('strong', { 'data-focus': true }, 'Se terminó el tiempo para pagar'),
        h('p', {}, b.paymentStatus === 'rejected' ? 'El pago no se completó y el horario se liberó. No se cobró nada.' : 'El horario se liberó porque el pago no se completó a tiempo. No se cobró nada.'),
        h('p', {}, 'Podés intentarlo otra vez: si el horario sigue libre, lo volvemos a guardar con los mismos datos.')),
      h('div', { class: 'actions' }, retryBtn('Volver a intentar el pago'), changeBtn));
  } else {
    head = h('div', { class: 'notice warn' }, h('strong', { 'data-focus': true }, 'Esta reserva fue cancelada'), contact);
  }

  const resultBox = h('div', { 'aria-live': 'polite', id: 'reintento' });
  show(head, resultBox, details, b.status === 'confirmed' ? h('div', { class: 'actions' }, h('a', { class: 'btn btn-block', href: '/' }, 'Reservar otro viaje'), contact) : null,
    demoTools(b, token));

  if (keepPolling) pollTimer = setTimeout(() => refreshStatus(b), 4000);
}

async function refreshStatus(prev) {
  // Solo vuelve a dibujar si algo cambió, para no mover el foco de quien está leyendo.
  const params = new URLSearchParams(location.search);
  try {
    const b = await api(`${location.pathname.replace('/reserva/', '/api/bookings/')}?t=${encodeURIComponent(params.get('t') || '')}`);
    if (b.status !== prev.status || b.paymentStatus !== prev.paymentStatus) return renderStatus();
  } catch { /* se reintenta */ }
  pollTimer = setTimeout(() => refreshStatus(prev), 4000);
}

async function retry(btn, b, token) {
  btn.disabled = true;
  btn.textContent = 'Preparando el pago…';
  const box = $('#reintento');
  try {
    const data = await api(`/api/bookings/${encodeURIComponent(b.code)}/retry`, { method: 'POST', body: { t: token } });
    location.href = data.checkoutUrl;
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Volver a intentar el pago';
    box.replaceChildren(err.code === 'not_available' ? unavailableNotice(err) : errorNotice(err.message));
    box.scrollIntoView({ block: 'start' });
  }
}

function demoTools(b, token) {
  if (!config.demo?.payments || b.paymentStatus !== 'pending') return null;
  const act = async (outcome) => {
    await api(`/api/demo/bookings/${b.code}/settle`, { method: 'POST', body: { t: token, outcome } }).catch((e) => alertBox(e.message));
    renderStatus();
  };
  return h('div', { class: 'demo-tools' },
    h('h3', {}, 'Herramientas de demostración (no aparecen en producción)'),
    h('p', {}, 'Simulá lo que informaría Mercado Pago más tarde sobre este pago pendiente:'),
    h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: () => act('approve') }, 'Se acreditó el pago'),
      h('button', { type: 'button', onclick: () => act('reject') }, 'El pago fue rechazado')));
}

function alertBox(msg) {
  main.prepend(errorNotice(msg));
}

// ───────────── inicio ─────────────
async function start() {
  try {
    config = await api('/api/config');
  } catch (e) {
    main.replaceChildren(errorNotice(e.message, () => location.reload()));
    return;
  }
  document.title = `Reservá tu viaje · ${config.businessName}`;
  $('#business-name').textContent = config.businessName;
  const banner = demoBanner(config.demo);
  if (banner) $('#banner').replaceChildren(banner);
  $('#footer').replaceChildren(
    h('p', {}, config.businessName, config.businessPhone ? ' · ' : '', config.businessPhone ? h('a', { href: `tel:${config.businessPhone.replace(/[^\d+]/g, '')}` }, config.businessPhone) : ''),
    h('p', {}, h('a', { href: '/chofer' }, 'Acceso del chofer')));

  const onStatus = location.pathname.startsWith('/reserva/');
  const paso = new URLSearchParams(location.search).get('paso');
  // Guía para pasajeros nuevos: botón "Ayuda" siempre; la primera vez, además, una tarjeta que la ofrece.
  setupTutorial(config);
  if (onStatus) return renderStatus();
  state.step = paso || state.step || 'dia';
  history.replaceState({ step: state.step }, '', state.step === 'dia' ? '/' : `/?paso=${state.step}`);
  render();
}

start();
