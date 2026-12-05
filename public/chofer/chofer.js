// Panel privado del chofer.
import { wazeUrl, googleUrl, openWaze } from '../nav.js';
import { api, h, $, fill, animate, icon, money, kmLabel, durationLabel, longDate, addressField, demoBanner } from '../ui.js';

const main = $('#contenido');
let config = null;
let view = new URLSearchParams(location.search).get('ver') || 'hoy';
let agendaDate = null;

const VIEWS = [
  ['hoy', 'Hoy'],
  ['agenda', 'Agenda'],
  ['nuevo', 'Cargar viaje'],
  ['horarios', 'Mi agenda'],
  ['ajustes', 'Tarifa y ajustes'],
  ['revisar', 'Para revisar'],
  ['mensajes', 'Mensajes'],
];

function setView(v, push = true) {
  view = v;
  if (push) history.pushState({ v }, '', v === 'hoy' ? '/chofer' : `/chofer?ver=${v}`);
  render();
}
window.addEventListener('popstate', (e) => { view = e.state?.v || 'hoy'; render(); });

function tabs(reviewCount) {
  return h('nav', { 'aria-label': 'Secciones del panel' },
    h('div', { class: 'tabs' },
      VIEWS.map(([id, label]) => h('button', {
        type: 'button', 'aria-current': id === view ? 'page' : null, onclick: () => setView(id),
      }, label, id === 'revisar' && reviewCount ? h('span', { class: 'badge' }, reviewCount) : null)),
      h('button', { type: 'button', class: 'btn-link', onclick: logout }, 'Salir')));
}

let lastReview = 0;
function frame(title, ...content) {
  fill(main, tabs(lastReview), h('h1', { tabindex: '-1' }, title), ...content);
  animate(main, 'enter');
  main.querySelector('h1').focus({ preventScroll: true });
}

async function logout() {
  await api('/api/chofer/logout', { method: 'POST' }).catch(() => {});
  renderLogin();
}

function errorBox(e) {
  return h('div', { class: 'notice err', role: 'alert' }, h('strong', {}, 'No se pudo completar.'), e.message);
}

// ───────── Viajes ─────────
const PAY = {
  approved: ['ok', 'Pagado con Mercado Pago'],
  pending: ['warn', 'Pago en verificación'],
  none: ['info', 'Esperando el pago'],
  rejected: ['err', 'Pago rechazado (puede reintentar)'],
  cash: ['warn', 'Cobrar en el viaje'],
  paid_offline: ['ok', 'Pagado aparte'],
  refunded: ['err', 'Pago devuelto'],
};

// Google Maps (alternativa): desde donde está el chofer hasta la búsqueda, y el viaje completo A → B.
const pickupUrl = (t) => googleUrl({ lat: t.originLat, lng: t.originLng, label: t.origin });
const tripUrl = (t) => googleUrl({ lat: t.destLat, lng: t.destLng, label: t.destination }, { lat: t.originLat, lng: t.originLng, label: t.origin });

// ───────── Navegación (Waze, con Google Maps como alternativa) ─────────
// Preferencias de Nicolas (Mi agenda): evitar peajes al ir a buscar al pasajero y evitar caminos sin pavimentar.
let navPrefs = { pickupAvoidTolls: false, avoidUnpaved: true };
async function loadNavPrefs() {
  try {
    const s = await api('/api/chofer/ajustes');
    navPrefs = { pickupAvoidTolls: Boolean(s.pickupAvoidTolls), avoidUnpaved: s.avoidUnpaved !== false };
  } catch { /* se usan las de siempre */ }
}

const waze = (o) => wazeUrl({ ...o, avoidUnpaved: navPrefs.avoidUnpaved });
/** Botón de Waze: enlace https y, en iPhone, apertura directa de la app. */
const wazeBtn = (o, label) => h('a', {
  class: 'btn btn-waze', href: waze(o), target: '_blank', rel: 'noopener',
  onclick: (e) => openWaze(e, { ...o, avoidUnpaved: navPrefs.avoidUnpaved }),
}, icon('map'), label);

function routeChip(t) {
  if (t.tollFree === null || t.tollFree === undefined) return 'Viaje cargado sin elegir camino';
  return t.tollFree ? `${t.routeLabel} · Sin peaje` : `${t.routeLabel} · Peaje incluido${t.tollLabel ? ` (${t.tollLabel})` : ''}`;
}

/** Los dos tramos del viaje, cada uno con su botón de Waze. */
function legs(t) {
  const hasPickup = t.originLat !== null && t.originLat !== undefined;
  const hasDest = t.destLat !== null && t.destLat !== undefined;
  const gm = (url) => h('a', { class: 'leg-alt', href: url, target: '_blank', rel: 'noopener' }, 'Abrir en Google Maps');
  return h('div', { class: 'legs' },
    h('section', { class: 'leg' },
      h('p', { class: 'leg-title' }, '1 · Buscar al pasajero', h('span', { class: 'leg-time' }, `${t.time} h`)),
      h('p', { class: 'leg-addr' }, t.origin),
      wazeBtn({ lat: t.originLat, lng: t.originLng, label: t.origin, avoidTolls: navPrefs.pickupAvoidTolls },
        hasPickup ? 'Ir a buscar al pasajero' : 'Revisar la dirección en Waze'),
      hasPickup ? null : h('p', { class: 'hint' }, 'Esta dirección se cargó escrita, sin ubicación exacta: Waze te muestra la búsqueda para que elijas el lugar correcto antes de salir.'),
      h('p', { class: 'hint' }, navPrefs.pickupAvoidTolls ? 'Tus preferencias: sin peajes para ir a buscarlo.' : 'Tus preferencias: peajes permitidos para ir a buscarlo.'),
      gm(pickupUrl(t))),
    h('section', { class: 'leg' },
      h('p', { class: 'leg-title' }, '2 · Llevarlo al destino', h('span', { class: 'leg-time' }, `llega ${t.arrival} h`)),
      h('p', { class: 'leg-addr' }, t.destination),
      h('p', { class: 'route-agreed' }, h('strong', {}, routeChip(t)), h('span', {}, ` · Cobrado ${t.totalLabel}`)),
      wazeBtn({ lat: t.destLat, lng: t.destLng, label: t.destination, avoidTolls: t.tollFree === true },
        hasDest ? 'Ir al destino' : 'Revisar el destino en Waze'),
      h('p', { class: 'hint' }, t.tollFree === true
        ? 'Waze se abre evitando peajes, como eligió el pasajero.'
        : t.tollFree === false ? 'Waze se abre con peajes permitidos (el pasajero pagó el peaje).' : ''),
      h('p', { class: 'hint' }, 'Waze calcula su propio recorrido y puede sugerir un desvío por tránsito: el camino acordado y cobrado es el de arriba.'),
      (t.roadHits || []).length ? h('div', { class: 'notice warn' },
        h('strong', {}, 'Tu observación sobre este camino:'),
        h('ul', {}, t.roadHits.map((r) => h('li', {}, `${r.label}: ${r.kindLabel}${r.note ? ` (${r.note})` : ''}`)))) : null,
      gm(tripUrl(t))));
}

function tripCard(t, { next = false, onChange } = {}) {
  const [pcls, plabel] = PAY[t.paymentStatus] || ['info', t.paymentStatus];
  const statusPill = t.status === 'hold'
    ? h('span', { class: 'pill info' }, `Retenido hasta ${t.holdExpiresLabel} h`)
    : t.status === 'conflict' ? h('span', { class: 'pill err' }, 'Pago con horario ocupado') : null;
  return h('article', { class: `trip${next ? ' next' : ''}` },
    next ? h('p', { class: 'steps' }, t.date === config.today ? 'Próximo pasajero a buscar' : `Próximo viaje · ${longDate(t.date)}`) : null,
    h('div', { class: 'when' }, `${t.time} h`, h('span', { class: 'hint' }, ` → llega ${t.arrival} h`)),
    h('div', { class: 'who' }, t.passengerName, ' ', h('span', { class: 'hint' }, `· ${t.code}`)),
    h('p', {}, h('span', { class: `pill ${pcls}` }, plabel), ' ', statusPill),
    t.passengers || t.playlistUrl ? h('p', { class: 'trip-extras' },
      t.passengers ? h('span', { class: 'pill' }, icon('people'), t.passengers === 1 ? '1 pasajero' : `${t.passengers} pasajeros`) : null,
      t.playlistUrl ? h('a', { class: 'btn btn-small btn-music', href: t.playlistUrl, target: '_blank', rel: 'noopener noreferrer' },
        icon('music'), `Playlist${t.playlistService ? ` de ${t.playlistService}` : ''}`) : null) : null,
    h('dl', {},
      h('dt', {}, 'Duración'), h('dd', {}, `${durationLabel(t.durationMin)}${t.distanceKm ? ` · ${kmLabel(t.distanceKm)}` : ''}`),
      h('dt', {}, 'Importe'), h('dd', {}, t.tollLabel ? `${t.totalLabel} (viaje ${t.tripLabel} + peajes ${t.tollLabel})` : t.totalLabel),
      h('dt', {}, 'Celular'), h('dd', {}, t.passengerPhoneLabel),
      t.notes ? [h('dt', {}, 'Notas'), h('dd', {}, t.notes)] : null),
    legs(t),
    h('div', { class: 'btns' },
      h('a', { class: 'btn', href: `tel:+${t.passengerPhone}` }, icon('phone'), 'Llamar'),
      h('a', { class: 'btn', href: `https://wa.me/${t.passengerPhone}`, target: '_blank', rel: 'noopener' }, icon('chat'), 'WhatsApp'),
      onChange && t.status !== 'cancelled' ? h('button', {
        type: 'button', class: 'btn-danger',
        onclick: async (e) => {
          const btn = e.currentTarget;
          // Primer toque: pide confirmación en el mismo botón (sin ventanas emergentes).
          if (!btn.dataset.armed) {
            btn.dataset.armed = '1';
            btn.textContent = 'Tocá otra vez para cancelar';
            const note = h('p', { class: 'field-error span-all', role: 'status' },
              `Se cancela el viaje y el horario queda libre.${t.paymentStatus === 'approved' ? ' La devolución se hace desde Mercado Pago.' : ''}`);
            btn.parentElement.append(note);
            return;
          }
          btn.disabled = true;
          try { await api(`/api/chofer/viajes/${t.id}/cancelar`, { method: 'POST' }); onChange(); } catch (err) { btn.parentElement.append(errorBox(err)); }
        },
      }, 'Cancelar') : null));
}

async function renderToday() {
  await loadNavPrefs();
  frame('Hoy', h('p', {}, 'Cargando…'));
  const d = await api('/api/chofer/hoy');
  lastReview = d.reviewCount;
  const list = d.trips.filter((t) => !d.next || t.id !== d.next.id);
  const mp = await api('/api/chofer/mercadopago').catch(() => null);
  frame(`Hoy, ${d.dateLabel}`,
    mp && mp.oauthEnabled && !mp.connected ? h('div', { class: 'notice warn' },
      h('strong', {}, 'Conectá tu Mercado Pago para cobrar las reservas.'),
      h('a', { class: 'btn btn-small', href: '/api/chofer/mercadopago/conectar' }, 'Conectar Mercado Pago')) : null,
    await pushCard(),
    d.reviewCount ? h('div', { class: 'notice warn' }, h('strong', {}, `Tenés ${d.reviewCount} ${d.reviewCount === 1 ? 'caso' : 'casos'} para revisar.`), h('button', { type: 'button', class: 'btn-small', onclick: () => setView('revisar') }, 'Ver')) : null,
    d.next ? tripCard(d.next, { next: true, onChange: renderToday }) : h('div', { class: 'notice info' }, h('strong', {}, 'No hay viajes próximos.')),
    h('h2', { class: 'section-title' }, d.trips.length ? `Viajes de hoy (${d.trips.length})` : 'No hay viajes hoy'),
    list.map((t) => tripCard(t, { onChange: renderToday })));
}

async function renderAgenda() {
  await loadNavPrefs();
  agendaDate = agendaDate || config.today;
  const shift = (n) => {
    const [y, m, dd] = agendaDate.split('-').map(Number);
    agendaDate = new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
    renderAgenda();
  };
  const input = h('input', { type: 'date', id: 'fecha', value: agendaDate, onchange: (e) => { if (e.target.value) { agendaDate = e.target.value; renderAgenda(); } } });
  const content = h('div', { 'aria-live': 'polite' }, h('p', {}, 'Cargando…'));
  frame('Agenda',
    h('label', { for: 'fecha' }, 'Fecha'),
    h('div', { class: 'datebar' },
      h('button', { type: 'button', 'aria-label': 'Día anterior', onclick: () => shift(-1) }, icon('left')),
      input,
      h('button', { type: 'button', 'aria-label': 'Día siguiente', onclick: () => shift(1) }, icon('right'))),
    content);
  try {
    const d = await api(`/api/chofer/agenda?date=${agendaDate}`);
    fill(content,
      h('h2', {}, longDate(d.date)),
      d.blocks.length ? h('div', { class: 'notice warn' }, h('strong', {}, 'Bloqueos'), h('ul', {}, d.blocks.map((b) => h('li', {}, b.label, b.reason ? ` — ${b.reason}` : '')))) : null,
      d.trips.length ? d.trips.map((t) => tripCard(t, { onChange: renderAgenda })) : h('p', {}, 'No hay viajes este día.'),
    );
  } catch (e) {
    content.replaceChildren(errorBox(e));
  }
}

// ───────── Cargar viaje telefónico ─────────
function renderNewTrip() {
  const f = { date: config.today, time: '09:00', paymentStatus: 'cash', passengers: '1' };
  let quote = null;
  const out = h('div', { 'aria-live': 'polite' });
  const quoteBox = h('div', { 'aria-live': 'polite' });
  const inp = (id, label, attrs = {}) => [h('label', { for: id }, label), h('input', { id, ...attrs, oninput: (e) => { f[id] = e.target.value; } })];
  const durationInput = h('input', { id: 'durationMin', type: 'number', min: '5', step: '5', inputmode: 'numeric', oninput: (e) => { f.durationMin = e.target.value; } });
  const totalInput = h('input', { id: 'total', type: 'number', min: '0', step: '1', inputmode: 'numeric', oninput: (e) => { f.total = e.target.value; } });
  let origin;
  let dest;
  const reset = () => { quote = null; quoteBox.replaceChildren(); };
  origin = addressField({ id: 'origen', label: 'Origen (dónde lo buscás)', onPick: (p) => { f.origin = p; reset(); } });
  dest = addressField({ id: 'destino', label: 'Destino', onPick: (p) => { f.dest = p; reset(); } });

  async function calc() {
    if (!f.origin || !f.dest) { (f.origin ? dest : origin).setError('Elegí la dirección de la lista.'); return; }
    try {
      quoteBox.replaceChildren(h('p', {}, 'Comparando caminos…'));
      const d = await api('/api/chofer/cotizar', { method: 'POST', body: { originId: f.origin.id, destinationId: f.dest.id, sessionToken: f.origin.session } });
      // Comparación de caminos: qué gana y qué pierde cada uno (tiempo, peaje y cuadras que marcaste).
      const use = (q) => {
        quote = q;
        durationInput.value = q.durationMin;
        totalInput.value = q.total;
        f.durationMin = q.durationMin;
        f.total = q.total;
        draw();
      };
      const card = (q) => h('button', { type: 'button', class: `route-option${quote === q ? ' selected' : ''}`, 'aria-pressed': quote === q ? 'true' : 'false', onclick: () => use(q) },
        h('span', { class: 'ro-title' }, `${q.routeLabel || 'Camino'} · ${durationLabel(q.durationMin)}`),
        h('span', { class: 'ro-toll' }, `${kmLabel(q.distanceKm)} · ${q.tollPending ? 'peaje a confirmar' : q.toll ? `peaje ${money(q.toll)}` : 'sin peaje'}`),
        h('span', { class: 'ro-price' }, `Total ${money(q.total)}`),
        h('ul', {}, q.compare.map((c) => h('li', {}, c))));
      const draw = () => quoteBox.replaceChildren(
        h('h3', {}, d.options.length > 1 ? 'Elegí el camino' : 'Camino'),
        h('div', { class: 'route-compare' }, d.options.map(card)),
        h('p', { class: 'hint' }, d.trafficNote),
        h('p', { class: 'hint' }, d.roadNote));
      use(d.options[0]);
    } catch (e) {
      if (e.field === 'origin') origin.setError(e.message);
      else if (e.field === 'destination') dest.setError(e.message);
      else quoteBox.replaceChildren(errorBox(e));
    }
  }

  async function submit(e) {
    e.preventDefault();
    out.replaceChildren();
    try {
      const body = {
        date: f.date, time: f.time, name: f.name, phone: f.phone, notes: f.notes, paymentStatus: f.paymentStatus,
        passengers: Number(f.passengers) || 1, playlist: (f.playlist || '').trim() || undefined,
        total: f.total, durationMin: Number(f.durationMin),
        ...(quote ? { quoteId: quote.id } : { origin: f.origin?.text || $('#origen')?.value, destination: f.dest?.text || $('#destino')?.value }),
      };
      const t = await api('/api/chofer/viajes', { method: 'POST', body });
      out.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, h('strong', {}, `Viaje cargado (${t.code}).`), `${longDate(t.date)} a las ${t.time} h. Ya ocupa ese horario en la agenda.`));
      out.scrollIntoView({ block: 'center' });
    } catch (err) {
      out.replaceChildren(errorBox(err));
      out.scrollIntoView({ block: 'center' });
    }
  }

  frame('Cargar un viaje acordado por teléfono',
    h('p', {}, 'Este viaje ocupa disponibilidad igual que una reserva web (más el margen entre viajes).'),
    h('form', { class: 'card', onsubmit: submit, novalidate: true },
      h('div', { class: 'grid2' },
        h('div', {}, ...inp('date', 'Fecha', { type: 'date', value: f.date, required: true })),
        h('div', {}, ...inp('time', 'Hora de salida', { type: 'time', value: f.time, step: '300', required: true }))),
      ...inp('name', 'Nombre del pasajero', { type: 'text', required: true }),
      ...inp('phone', 'Celular del pasajero', { type: 'tel', inputmode: 'tel', placeholder: '11 2345 6789', required: true }),
      ...inp('passengers', 'Cantidad de pasajeros', { type: 'number', min: '1', max: String(config.maxPassengers || 4), step: '1', inputmode: 'numeric', value: f.passengers }),
      origin.el, dest.el,
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: calc }, 'Calcular distancia, duración y precio')),
      quoteBox,
      h('div', { class: 'grid2' },
        h('div', {}, h('label', { for: 'durationMin' }, 'Duración (min)'), durationInput),
        h('div', {}, h('label', { for: 'total' }, 'Importe ($)'), totalInput)),
      h('fieldset', {},
        h('legend', { class: 'label' }, 'Pago'),
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'pago', value: 'cash', checked: true, onchange: () => { f.paymentStatus = 'cash'; } }), 'Se cobra en el viaje'),
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'pago', value: 'paid_offline', onchange: () => { f.paymentStatus = 'paid_offline'; } }), 'Ya está pagado')),
      ...inp('playlist', 'Playlist del pasajero (opcional)', { type: 'url', inputmode: 'url', placeholder: 'https://open.spotify.com/playlist/…' }),
      ...inp('notes', 'Notas (opcional)', { type: 'text' }),
      out,
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn-primary' }, 'Guardar viaje'))));
}

// ───────── Horarios y bloqueos ─────────
const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

/** Cómo se calculan los turnos: base de salida, margen operativo y cada cuánto se ofrecen salidas. */
function scheduleCard(s) {
  const v = { marginMin: s.marginMin, slotStepMin: s.slotStepMin, bufferPct: s.bufferPct, bufferMin: s.bufferMin };
  const out = h('div', { 'aria-live': 'polite' });
  const baseOut = h('div', { 'aria-live': 'polite' });
  const current = h('p', {}, 'Base actual: ', h('strong', {}, s.base?.label || 'sin cargar (el primer viaje se calcula desde el inicio de la jornada)'));
  const base = addressField({
    id: 'base', label: 'Cambiar la base de salida', placeholder: 'Calle y número, localidad',
    hint: 'Desde acá salís al empezar la jornada. Se usa para calcular a qué hora llegás a buscar al primer pasajero del día.',
    onPick: async (p) => {
      if (!p) return;
      try {
        const r = await api('/api/chofer/base', { method: 'PUT', body: { placeId: p.id, session: p.session } });
        current.replaceChildren('Base actual: ', h('strong', {}, r.base.label));
        baseOut.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, 'Base de salida guardada.'));
      } catch (e) { baseOut.replaceChildren(errorBox(e)); }
    },
  });
  async function save(e) {
    e.preventDefault();
    try {
      await api('/api/chofer/ajustes', { method: 'PUT', body: { marginMin: Number(v.marginMin), slotStepMin: Number(v.slotStepMin), bufferPct: Number(v.bufferPct), bufferMin: Number(v.bufferMin) } });
      out.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, 'Guardado. Los horarios que ven los pasajeros ya se calculan con estos valores.'));
    } catch (err) { out.replaceChildren(errorBox(err)); }
  }
  return h('section', { class: 'card' },
    h('h2', {}, 'Cómo se calculan tus turnos'),
    h('p', {}, 'Un horario se ofrece solo si llegás a buscar al pasajero (terminás el viaje anterior, sumás el margen y el manejo hasta su dirección) y si después llegás a tu reserva siguiente. Los tiempos de manejo se calculan por calles para cada recorrido, con un colchón por contratiempos.'),
    current, base.el, baseOut,
    h('form', { onsubmit: save, novalidate: true },
      h('label', { for: 'marginMin' }, 'Margen operativo por viaje (minutos)'),
      h('p', { class: 'hint' }, 'Tiempo extra después de dejar a cada pasajero (demoras, estacionar, cobrar). Se suma una sola vez por viaje.'),
      h('input', { id: 'marginMin', type: 'number', min: '0', max: '240', step: '1', inputmode: 'numeric', value: v.marginMin, oninput: (e) => { v.marginMin = e.target.value; } }),
      h('h3', {}, 'Colchón por contratiempos'),
      h('p', { class: 'hint' }, 'Se suma a cada tiempo de manejo que da el mapa (con el pasajero y yendo a buscarlo), por tránsito o demoras. Ejemplo con 40 % y mínimo 5: un viaje de 25 min se calcula como 35; uno de 10 min, como 15.'),
      h('div', { class: 'grid2' },
        h('div', {}, h('label', { for: 'bufferPct' }, 'Porcentaje extra (%)'),
          h('input', { id: 'bufferPct', type: 'number', min: '0', max: '200', step: '5', inputmode: 'numeric', value: v.bufferPct, oninput: (e) => { v.bufferPct = e.target.value; } })),
        h('div', {}, h('label', { for: 'bufferMin' }, 'Mínimo (minutos)'),
          h('input', { id: 'bufferMin', type: 'number', min: '0', max: '60', step: '1', inputmode: 'numeric', value: v.bufferMin, oninput: (e) => { v.bufferMin = e.target.value; } }))),
      h('label', { for: 'slotStepMin' }, 'Los pasajeros ven salidas cada'),
      h('select', { id: 'slotStepMin', onchange: (e) => { v.slotStepMin = e.target.value; } },
        [15, 20, 30, 60].map((n) => h('option', { value: n, selected: Number(v.slotStepMin) === n }, n === 60 ? '1 hora' : `${n} minutos`))),
      out,
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn-primary' }, 'Guardar'))));
}

/** Preferencias de navegación para Waze. */
function navCard(s) {
  const v = { pickupAvoidTolls: Boolean(s.pickupAvoidTolls), avoidUnpaved: s.avoidUnpaved !== false };
  const out = h('div', { 'aria-live': 'polite' });
  const save = async () => {
    try {
      await api('/api/chofer/ajustes', { method: 'PUT', body: v });
      navPrefs = { ...v };
      out.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, 'Guardado. Los botones de Waze de tu agenda ya usan estas preferencias.'));
    } catch (e) { out.replaceChildren(errorBox(e)); }
  };
  return h('section', { class: 'card' },
    h('h2', {}, 'Navegación con Waze'),
    h('p', {}, 'En cada viaje tenés "Ir a buscar al pasajero" e "Ir al destino". Para llevar al pasajero, Waze se abre según el camino que eligió y pagó (con o sin peaje).'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: v.pickupAvoidTolls, onchange: (e) => { v.pickupAvoidTolls = e.target.checked; save(); } }),
      'Evitar peajes cuando voy a buscar al pasajero'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: v.avoidUnpaved, onchange: (e) => { v.avoidUnpaved = e.target.checked; save(); } }),
      'Evitar calles sin pavimentar (en los dos tramos)'),
    h('p', { class: 'hint' }, 'La agenda calcula el tiempo para llegar a buscarlo con el camino más rápido; si evitás peajes, Waze puede tardar un poco más.'),
    out);
}

const ROAD_KINDS = { pozos: 'Pozos', lomas: 'Muchas lomas de burro', calzada: 'Calzada deteriorada', otro: 'Otro problema' };

/** "Marcar tramo en mal estado": una cuadra o tramo, con qué tiene y desde cuándo. */
async function roadsCard() {
  const box = h('section', { class: 'card' }, h('h2', {}, 'Calles en mal estado'), h('p', {}, 'Cargando…'));
  let d;
  try { d = await api('/api/chofer/tramos'); } catch (e) { box.replaceChildren(h('h2', {}, 'Calles en mal estado'), errorBox(e)); return box; }
  const f = { kind: 'pozos', note: '' };
  const out = h('div', { 'aria-live': 'polite' });
  const from = addressField({ id: 'tramo-desde', label: 'Desde (calle y altura)', placeholder: 'Ej.: Belgrano 300, Ramos Mejía', hint: 'Donde empieza la cuadra o el tramo.', onPick: (p) => { f.from = p; } });
  const to = addressField({ id: 'tramo-hasta', label: 'Hasta (misma calle)', placeholder: 'Ej.: Belgrano 400, Ramos Mejía', hint: 'Donde termina. Para una cuadra, la altura siguiente.', onPick: (p) => { f.to = p; } });
  async function add(e) {
    e.preventDefault();
    if (!f.from) { from.setError('Elegí de la lista dónde empieza.'); return; }
    if (!f.to) { to.setError('Elegí de la lista dónde termina.'); return; }
    try {
      const r = await api('/api/chofer/tramos', { method: 'POST', body: { fromId: f.from.id, toId: f.to.id, session: f.from.session, kind: f.kind, note: f.note } });
      const fresh = await roadsCard();
      box.replaceWith(fresh);
      fresh.querySelector('[aria-live]')?.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, `Marcado: ${r.report.label} (${r.report.kindLabel}). Los caminos que pasen por ahí se van a evitar cuando haya otra opción.`));
    } catch (err) {
      if (err.field === 'from') from.setError(err.message);
      else if (err.field === 'to') to.setError(err.message);
      else out.replaceChildren(errorBox(err));
    }
  }
  const active = d.reports.filter((r) => !r.resolved);
  const done = d.reports.filter((r) => r.resolved).slice(0, 5);
  fill(box,
    h('h2', {}, 'Calles en mal estado'),
    h('p', {}, 'Marcá una cuadra o un tramo que conviene evitar. Al cotizar, si un camino pasa por ahí y hay otro razonable, se ofrece el otro (con su precio y sus horarios). Los pasajeros no ven estas marcas.'),
    h('form', { onsubmit: add, novalidate: true },
      h('h3', {}, 'Marcar tramo en mal estado'),
      from.el, to.el,
      h('label', { for: 'tramo-tipo' }, '¿Qué tiene?'),
      h('select', { id: 'tramo-tipo', onchange: (e) => { f.kind = e.target.value; } }, Object.entries(ROAD_KINDS).map(([k, v]) => h('option', { value: k }, v))),
      h('label', { for: 'tramo-nota' }, 'Nota (opcional)'),
      h('input', { id: 'tramo-nota', type: 'text', placeholder: 'Ej.: pozo grande frente al 350', oninput: (e) => { f.note = e.target.value; } }),
      out,
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn-primary' }, 'Marcar tramo'))),
    h('h3', {}, 'Tramos marcados'),
    active.length ? active.map((r) => h('div', { class: 'road-report' },
      h('p', {}, h('strong', {}, r.label), ' · ', r.kindLabel),
      r.note ? h('p', { class: 'hint' }, r.note) : null,
      h('p', { class: 'hint' }, `Marcado el ${r.since.toLowerCase()} · `, h('a', { href: `https://www.google.com/maps/dir/?api=1&origin=${r.from.lat},${r.from.lng}&destination=${r.to.lat},${r.to.lng}`, target: '_blank', rel: 'noopener' }, 'Ver en el mapa')),
      h('button', { type: 'button', class: 'btn-small', onclick: async (e) => { e.currentTarget.disabled = true; await api(`/api/chofer/tramos/${r.id}/quitar`, { method: 'POST' }).catch(() => {}); box.replaceWith(await roadsCard()); } }, 'Quitar la marca (ya lo arreglaron)'))) : h('p', {}, 'No hay tramos marcados.'),
    done.length ? h('details', {}, h('summary', {}, 'Marcas quitadas'), done.map((r) => h('p', { class: 'road-report resolved' }, `${r.label} · ${r.kindLabel} · marcado el ${r.since.toLowerCase()}, quitado el ${r.resolvedLabel.toLowerCase()}`))) : null);
  return box;
}

const DIRS = { ambos: 'Ambos sentidos', hacia_capital: 'Hacia Capital', hacia_provincia: 'Hacia Provincia' };

/** Peajes detectados en los caminos y sus importes. Sin importe, el pasajero ve "Peaje a confirmar". */
async function tollsCard() {
  const box = h('section', { class: 'card' }, h('h2', {}, 'Peajes'), h('p', {}, 'Cargando…'));
  let d;
  try { d = await api('/api/chofer/peajes'); } catch (e) { box.replaceChildren(h('h2', {}, 'Peajes'), errorBox(e)); return box; }
  const plazaForm = (p) => {
    const rates = p.rates.map((r) => ({ ...r }));
    const out = h('div', { 'aria-live': 'polite' });
    const list = h('div', {});
    const draw = () => list.replaceChildren(...rates.map((r, i) => h('div', { class: 'toll-rate' },
      h('select', { 'aria-label': 'Sentido', onchange: (e) => { r.direction = e.target.value; } },
        Object.entries(DIRS).map(([k, v]) => h('option', { value: k, selected: r.direction === k }, v))),
      h('input', { type: 'time', value: r.start || '', 'aria-label': 'Desde (opcional)', onchange: (e) => { r.start = e.target.value || null; } }),
      h('input', { type: 'time', value: r.end || '', 'aria-label': 'Hasta (opcional)', onchange: (e) => { r.end = e.target.value || null; } }),
      h('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: r.amount ?? '', placeholder: 'Importe $', 'aria-label': 'Importe', oninput: (e) => { r.amount = e.target.value; } }),
      h('button', { type: 'button', class: 'btn-small', onclick: () => { rates.splice(i, 1); draw(); } }, 'Quitar'))));
    draw();
    let name = p.name;
    async function save() {
      try {
        await api(`/api/chofer/peajes/${p.id}`, { method: 'PUT', body: { name, rates: rates.map((r) => ({ direction: r.direction, start: r.start || null, end: r.start ? r.end : null, amount: Number(r.amount) })) } });
        out.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, 'Guardado. Se aplica a los viajes que se coticen desde ahora.'));
      } catch (e) { out.replaceChildren(errorBox(e)); }
    }
    return h('details', { class: 'toll', open: !p.rates.length },
      h('summary', {}, h('strong', {}, p.name), ' ', p.rates.length ? h('span', { class: 'pill ok' }, p.rates.map((r) => money(r.amount)).join(' / ')) : h('span', { class: 'pill warn' }, 'Sin importe')),
      h('p', { class: 'hint' }, `${p.operator ? `${p.operator} · ` : ''}`, h('a', { href: `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`, target: '_blank', rel: 'noopener' }, 'Ver en el mapa')),
      h('label', {}, 'Nombre', h('input', { type: 'text', value: p.name, oninput: (e) => { name = e.target.value; } })),
      h('p', { class: 'hint' }, 'Una fila por importe. La franja horaria es opcional (por ejemplo, hora pico). Si dejás una fila sin horario, vale para el resto del día.'),
      list,
      h('div', { class: 'btns-inline' },
        h('button', { type: 'button', class: 'btn-small', onclick: () => { rates.push({ direction: 'ambos', start: null, end: null, amount: '' }); draw(); } }, '+ Importe'),
        h('button', { type: 'button', class: 'btn-small btn-primary', onclick: save }, 'Guardar')),
      out);
  };
  box.replaceChildren(
    h('h2', {}, 'Peajes'),
    h('p', {}, 'Cuando un camino pasa por un peaje, se suma al precio del pasajero una vez por cruce. Los peajes aparecen acá solos la primera vez que alguien cotiza un camino que los atraviesa (se detectan en OpenStreetMap). El mapa no informa el precio: cargalo vos. Mientras no tenga importe, el pasajero ve "Peaje a confirmar" y se le ofrece el camino sin peaje.'),
    ...(d.plazas.length ? d.plazas.map(plazaForm) : [h('p', {}, 'Todavía no se detectó ningún peaje.')]));
  return box;
}

/** Ejemplos de Ituzaingó con tiempos de prueba, para comprobar el cálculo de turnos. */
function examplesCard() {
  const ex = { date: config.today, set: 'solo' };
  const out = h('div', { 'aria-live': 'polite' });
  async function load(e) {
    e.preventDefault();
    try {
      const r = await api('/api/chofer/ejemplos', { method: 'POST', body: ex });
      out.replaceChildren(h('div', { class: 'notice ok', role: 'status' },
        h('strong', {}, `Ejemplo cargado el ${longDate(ex.date).toLowerCase()}.`),
        h('p', {}, r.trips.map((t) => `${t.time} h: ${t.origin.replace(/, Ituzaingó$/, '')} → ${t.destination.replace(/, Ituzaingó$/, '')}`).join(' · ')),
        h('p', {}, 'Ahora abrí la página de reservas, elegí ese día y escribí "prueba" en las direcciones.')));
    } catch (err) { out.replaceChildren(errorBox(err)); }
  }
  async function clear() {
    try {
      const r = await api('/api/chofer/ejemplos', { method: 'DELETE' });
      out.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, `Se borraron ${r.cancelled} viaje(s) de ejemplo.`));
    } catch (err) { out.replaceChildren(errorBox(err)); }
  }
  return h('section', { class: 'card' },
    h('h2', {}, 'Probar con ejemplos de Ituzaingó'),
    h('p', {}, 'Carga viajes de ejemplo con tiempos de manejo fijos (de prueba) para ver cómo se calculan los turnos. En la página de reservas, los lugares de prueba aparecen al escribir "prueba".'),
    h('form', { onsubmit: load, novalidate: true },
      h('label', { for: 'ex-date' }, 'Día'),
      h('input', { id: 'ex-date', type: 'date', value: ex.date, onchange: (e) => { ex.date = e.target.value; } }),
      h('fieldset', {},
        h('legend', { class: 'label' }, 'Qué viajes cargar'),
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'ex-set', checked: true, onchange: () => { ex.set = 'solo'; } }), 'Ejemplos 1 y 2: un viaje a las 8:00 (Casa de Ana → Municipalidad, 10 min)'),
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'ex-set', onchange: () => { ex.set = 'siguiente'; } }), 'Ejemplos 3 y 4: el de las 8:00 y otro a las 9:00 (Estación Ituzaingó → Plaza Villa Udaondo)')),
      out,
      h('div', { class: 'actions' },
        h('button', { type: 'submit', class: 'btn-primary' }, 'Cargar ejemplo'),
        h('button', { type: 'button', class: 'btn-block', onclick: clear }, 'Borrar todos los viajes de ejemplo'))));
}

async function renderHours() {
  frame('Mi agenda', h('p', {}, 'Cargando…'));
  const [{ hours }, { blocks }, settings] = await Promise.all([api('/api/chofer/horarios'), api('/api/chofer/bloqueos'), api('/api/chofer/ajustes')]);
  const byDay = DAYS.map((_, wd) => hours.filter((x) => x.weekday === wd).map((x) => ({ start: x.start, end: x.end })));
  const hoursOut = h('div', { 'aria-live': 'polite' });
  const daysBox = h('div', {});

  function drawDays() {
    daysBox.replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((wd) => h('div', { class: 'hours-day' },
      h('h3', {}, DAYS[wd], byDay[wd].length ? '' : ' · no trabajo'),
      byDay[wd].map((r, i) => h('div', { class: 'hours-row' },
        h('input', { type: 'time', value: r.start, 'aria-label': `${DAYS[wd]}, desde`, onchange: (e) => { r.start = e.target.value; } }),
        h('input', { type: 'time', value: r.end, 'aria-label': `${DAYS[wd]}, hasta`, onchange: (e) => { r.end = e.target.value; } }),
        h('button', { type: 'button', class: 'btn-small', 'aria-label': `Quitar franja de ${DAYS[wd]}`, onclick: () => { byDay[wd].splice(i, 1); drawDays(); } }, 'Quitar'))),
      h('button', { type: 'button', class: 'btn-small', onclick: () => { byDay[wd].push({ start: '08:00', end: '20:00' }); drawDays(); } }, byDay[wd].length ? '+ Otra franja' : '+ Trabajo este día'))));
  }
  drawDays();

  async function saveHours() {
    try {
      await api('/api/chofer/horarios', { method: 'PUT', body: { hours: byDay.flatMap((rows, wd) => rows.map((r) => ({ weekday: wd, ...r }))) } });
      hoursOut.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, 'Horarios guardados.'));
    } catch (e) { hoursOut.replaceChildren(errorBox(e)); }
  }

  const blk = { date: config.today, allDay: true, start: '13:00', end: '15:00' };
  const blkOut = h('div', { 'aria-live': 'polite' });
  const timeRow = h('div', { class: 'grid2', hidden: true },
    h('div', {}, h('label', { for: 'b-start' }, 'Desde'), h('input', { id: 'b-start', type: 'time', value: blk.start, onchange: (e) => { blk.start = e.target.value; } })),
    h('div', {}, h('label', { for: 'b-end' }, 'Hasta'), h('input', { id: 'b-end', type: 'time', value: blk.end, onchange: (e) => { blk.end = e.target.value; } })));
  const untilRow = h('div', {}, h('label', { for: 'b-to' }, 'Hasta el día (opcional)'), h('input', { id: 'b-to', type: 'date', onchange: (e) => { blk.dateTo = e.target.value; } }));

  async function addBlock(e) {
    e.preventDefault();
    try {
      const r = await api('/api/chofer/bloqueos', { method: 'POST', body: blk });
      renderHours().then(() => {
        $('#bloqueos-out')?.replaceChildren(h('div', { class: r.overlappingTrips ? 'notice warn' : 'notice ok', role: 'status' },
          `Bloqueo agregado: ${r.block.label}.`, r.overlappingTrips ? ` Ojo: hay ${r.overlappingTrips} viaje(s) en esa franja; no se cancelan solos.` : ''));
      });
    } catch (err) { blkOut.replaceChildren(errorBox(err)); }
  }

  const [tolls, roads] = await Promise.all([tollsCard(), roadsCard()]);
  frame('Mi agenda',
    scheduleCard(settings),
    navCard(settings),
    roads,
    tolls,
    h('section', { class: 'card' },
      h('h2', {}, 'Días y horarios habituales (tu jornada)'),
      h('p', {}, 'Los pasajeros solo ven salidas dentro de estas franjas, y el viaje tiene que terminar antes del cierre.'),
      daysBox, hoursOut,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn-primary', onclick: saveHours }, 'Guardar horarios'))),
    h('section', { class: 'card' },
      h('h2', {}, 'Bloquear un día o una franja'),
      h('form', { onsubmit: addBlock, novalidate: true },
        h('label', { for: 'b-date' }, 'Día'),
        h('input', { id: 'b-date', type: 'date', value: blk.date, onchange: (e) => { blk.date = e.target.value; } }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { blk.allDay = e.target.checked; timeRow.hidden = blk.allDay; untilRow.hidden = !blk.allDay; } }), 'Todo el día'),
        untilRow, timeRow,
        h('label', { for: 'b-reason' }, 'Motivo (solo lo ves vos)'),
        h('input', { id: 'b-reason', type: 'text', placeholder: 'Ej.: service del auto', oninput: (e) => { blk.reason = e.target.value; } }),
        blkOut,
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn-primary' }, 'Bloquear')))),
    h('section', { class: 'card' },
      h('h2', {}, 'Bloqueos próximos'),
      h('div', { id: 'bloqueos-out', 'aria-live': 'polite' }),
      blocks.length ? h('ul', {}, blocks.map((b) => h('li', { class: 'msg' }, b.label, b.reason ? ` — ${b.reason}` : '', ' ',
        h('button', { type: 'button', class: 'btn-small', onclick: async () => { await api(`/api/chofer/bloqueos/${b.id}`, { method: 'DELETE' }); renderHours(); } }, 'Quitar')))) : h('p', {}, 'No hay bloqueos.')),
    settings.examples ? examplesCard() : null);
}

// ───────── Ajustes ─────────
async function renderSettings() {
  frame('Tarifa y ajustes', h('p', {}, 'Cargando…'));
  const s = await api('/api/chofer/ajustes');
  const out = h('div', { 'aria-live': 'polite' });
  const v = { ...s, driverPhone: s.driverPhone ? s.driverPhone.replace(/^549/, '') : '' };
  const field = (id, label, hint, attrs) => [
    h('label', { for: id }, label),
    hint ? h('p', { class: 'hint' }, hint) : null,
    h('input', { id, value: v[id] ?? '', ...attrs, oninput: (e) => { v[id] = e.target.value; } }),
  ];
  const INTEG = {
    maps: { demo: 'Demostración (direcciones de ejemplo)', google: 'Google Maps', osm: 'OpenStreetMap' },
    payments: { demo: 'Demostración (pagos simulados)', mercadopago_test: 'Mercado Pago · credenciales de prueba', mercadopago: 'Mercado Pago' },
    messaging: { demo: 'Demostración (mensajes simulados)', none: 'Sin WhatsApp (ven la confirmación en la página)', whatsapp: 'WhatsApp Business' },
  };

  async function submit(e) {
    e.preventDefault();
    try {
      await api('/api/chofer/ajustes', {
        method: 'PUT',
        body: {
          businessName: v.businessName, businessPhone: v.businessPhone || null, driverPhone: v.driverPhone || null,
          ratePerKm: Number(v.ratePerKm),
          minNoticeMin: Number(v.minNoticeMin), holdMin: Number(v.holdMin), horizonDays: Number(v.horizonDays),
          maxPassengers: Number(v.maxPassengers),
        },
      });
      out.replaceChildren(h('div', { class: 'notice ok', role: 'status' }, 'Ajustes guardados. La nueva tarifa se aplica a los viajes que se coticen desde ahora; los ya reservados mantienen su precio.'));
    } catch (err) { out.replaceChildren(errorBox(err)); }
    out.scrollIntoView({ block: 'center' });
  }

  const params = new URLSearchParams(location.search);
  const mpResult = params.get('mp');
  if (mpResult) history.replaceState({ v: 'ajustes' }, '', '/chofer?ver=ajustes');

  frame('Tarifa y ajustes',
    mpResult === 'conectado' ? h('div', { class: 'notice ok', role: 'status' }, h('strong', {}, 'Mercado Pago conectado.'), 'Desde ahora los pagos de los pasajeros entran a esta cuenta.') : null,
    mpResult === 'error' ? h('div', { class: 'notice err', role: 'alert' }, h('strong', {}, 'No se pudo conectar Mercado Pago.'), params.get('motivo') || 'Probá de nuevo.') : null,
    mpCard(s.mercadopago),
    h('form', { class: 'card', onsubmit: submit, novalidate: true },
      ...field('ratePerKm', 'Tarifa por kilómetro ($)', 'El precio de cada viaje es kilómetros × esta tarifa.', { type: 'number', min: '1', step: '1', inputmode: 'numeric' }),
      h('p', { class: 'hint' }, 'El margen entre viajes, la base de salida y cada cuánto se ofrecen salidas están en "Mi agenda".'),
      ...field('minNoticeMin', 'Anticipación mínima (minutos)', 'No se puede reservar un viaje que sale antes de este tiempo.', { type: 'number', min: '0', step: '15', inputmode: 'numeric' }),
      ...field('holdMin', 'Tiempo para pagar (minutos)', 'Mientras el pasajero paga, el horario queda retenido este tiempo (entre 5 y 60).', { type: 'number', min: '5', max: '60', inputmode: 'numeric' }),
      ...field('horizonDays', 'Días hacia adelante que se pueden reservar', null, { type: 'number', min: '1', max: '365', inputmode: 'numeric' }),
      ...field('maxPassengers', 'Pasajeros como máximo por viaje', 'El pasajero elige cuántos viajan, hasta este número.', { type: 'number', min: '1', max: '20', step: '1', inputmode: 'numeric' }),
      ...field('businessName', 'Nombre del servicio', 'Aparece arriba en la página de reservas y en los mensajes.', { type: 'text' }),
      ...field('businessPhone', 'Teléfono de contacto para pasajeros (opcional)', null, { type: 'tel', inputmode: 'tel' }),
      ...field('driverPhone', 'Tu celular para recibir avisos de viajes', 'Código de área sin 0 y número sin 15. Ej.: 11 2345 6789.', { type: 'tel', inputmode: 'tel' }),
      out,
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn-primary' }, 'Guardar ajustes'))),
    h('section', { class: 'card' },
      h('h2', {}, 'Conexiones'),
      h('ul', {},
        h('li', {}, 'Mapas: ', h('strong', {}, INTEG.maps[s.integrations.maps])),
        h('li', {}, 'Pagos: ', h('strong', {}, !s.mercadopago?.simulated && (s.mercadopago?.connected || s.mercadopago?.usingAgencyToken) ? 'Mercado Pago' : config.appEnv === 'production' ? 'Falta conectar Mercado Pago' : INTEG.payments.demo)),
        h('li', {}, 'Mensajes al pasajero: ', h('strong', {}, INTEG.messaging[s.integrations.messaging])),
        h('li', {}, 'Avisos al chofer: ', h('strong', {}, 'Notificación web')))));
}

/** Tarjeta para conectar la cuenta de Mercado Pago del cliente (los pagos le entran a él). */
function mpCard(st) {
  if (!st) return null;
  const box = h('section', { class: 'card' }, h('h2', {}, 'Cobros con Mercado Pago'));
  if (st.canSimulate) {
    const toggle = async (on, btn) => {
      btn.disabled = true;
      await api('/api/chofer/pagos-simulados', { method: 'POST', body: { on } }).catch(() => {});
      setView('ajustes', false);
    };
    box.append(st.simulated
      ? h('div', { class: 'notice info' },
        h('strong', {}, 'Pago simulado activado'),
        h('p', {}, 'Los pasajeros ven una pantalla de pago de prueba y la reserva se confirma sin cobrar. Sirve para mostrar la página.'),
        h('button', { type: 'button', class: 'btn-small', onclick: (e) => toggle(false, e.currentTarget) }, 'Cobrar con Mercado Pago'))
      : h('div', { class: 'notice' },
        h('p', {}, 'Para mostrar la página sin cobrar, activá el pago simulado.'),
        h('button', { type: 'button', class: 'btn-small', onclick: (e) => toggle(true, e.currentTarget) }, 'Activar pago simulado')));
  }
  if (st.connected) {
    box.append(
      h('p', {}, h('span', { class: 'pill ok' }, 'Conectado'), ' ', st.nickname ? `Cuenta: ${st.nickname}.` : '', st.live === false ? ' (modo prueba)' : ''),
      h('p', { class: 'hint' }, 'Los pagos de los pasajeros entran directo a esta cuenta de Mercado Pago.'),
      h('button', {
        type: 'button', class: 'btn-small btn-danger',
        onclick: async (e) => {
          const btn = e.currentTarget;
          if (!btn.dataset.armed) { btn.dataset.armed = '1'; btn.textContent = 'Tocá otra vez para desconectar'; return; }
          await api('/api/chofer/mercadopago/desconectar', { method: 'POST' }).catch(() => {});
          setView('ajustes', false);
        },
      }, 'Desconectar'),
    );
  } else if (st.oauthEnabled) {
    box.append(
      h('p', {}, st.usingAgencyToken
        ? 'Ahora se cobra con la cuenta de prueba de la agencia. Conectá tu cuenta para recibir los pagos de los pasajeros.'
        : 'Conectá tu cuenta para empezar a recibir los pagos de los pasajeros. Vas a entrar con tu usuario de Mercado Pago y tocar "Autorizar"; no compartís tu contraseña con nadie.'),
      h('a', { class: 'btn btn-primary', href: '/api/chofer/mercadopago/conectar' }, 'Conectar Mercado Pago'),
    );
  } else {
    box.append(h('p', {}, st.usingAgencyToken
      ? 'Se cobra con la cuenta de Mercado Pago configurada por la agencia.'
      : 'Los pagos están en modo demostración. Para cobrar de verdad falta configurar la aplicación de Mercado Pago de la agencia.'));
  }
  return box;
}

// ───────── Revisar ─────────
async function renderReview() {
  frame('Para revisar', h('p', {}, 'Cargando…'));
  const d = await api('/api/chofer/revisar');
  lastReview = d.bookings.length + d.payments.length;
  const resolve = (url) => async () => { await api(url, { method: 'POST' }); renderReview(); };
  frame('Para revisar',
    h('p', {}, 'Pagos aprobados que no pudieron confirmarse, pagos duplicados o con importe distinto. Resolvelos con el pasajero (otro horario o devolución desde Mercado Pago) y marcalos como resueltos.'),
    !d.bookings.length && !d.payments.length ? h('div', { class: 'notice ok' }, 'No hay nada pendiente.') : null,
    d.bookings.map((b) => h('div', {},
      h('div', { class: 'notice err' }, h('strong', {}, b.reviewReason)),
      tripCard(b),
      h('button', { type: 'button', class: 'btn-block', onclick: resolve(`/api/chofer/revisar/reserva/${b.id}/resolver`) }, 'Marcar como resuelto'))),
    d.payments.filter((p) => !d.bookings.some((b) => b.code === p.code && /ocupado/.test(p.reason))).map((p) => h('div', { class: 'card' },
      h('p', {}, h('strong', {}, p.reason)),
      h('p', {}, `Pago ${p.providerPaymentId} · ${money(p.amount)} · estado ${p.status}`),
      p.code ? h('p', {}, `Reserva ${p.code} · ${p.passengerName} · ${p.passengerPhoneLabel}${p.when ? ` · ${p.when}` : ''}`) : null,
      p.passengerPhone ? h('a', { class: 'btn', href: `tel:+${p.passengerPhone}` }, icon('phone'), 'Llamar') : null, ' ',
      h('button', { type: 'button', onclick: resolve(`/api/chofer/revisar/pago/${p.id}/resolver`) }, 'Marcar como resuelto'))));
}

// ───────── Mensajes ─────────
async function renderMessages() {
  frame('Mensajes', h('p', {}, 'Cargando…'));
  const d = await api('/api/chofer/mensajes');
  const ST = {
    simulated: ['info', config.appEnv === 'production' ? 'No enviado · WhatsApp no conectado' : 'Simulado · no se envió'],
    accepted: ['warn', 'Enviado · sin confirmación de entrega'],
    delivered: ['ok', 'Entregado'],
    failed: ['err', 'Falló'],
    pending: ['info', 'En cola'],
    sending: ['info', 'Enviando'],
  };
  frame('Mensajes',
    h('section', { class: 'card' },
      h('h2', {}, 'Cómo salen los avisos'),
      h('p', {}, 'Cuando se acredita un pago se confirma la reserva y se generan dos avisos: uno para vos y otro para el pasajero (al celular que cargó en esa reserva).'),
      h('ul', {},
        h('li', {}, 'Para vos: notificación en el celular donde tocaste "Activar avisos" (sección Hoy). Si no hay ninguno, por WhatsApp al ', d.driverPhoneLabel ? h('strong', {}, d.driverPhoneLabel) : 'celular cargado en Ajustes', '.'),
        h('li', {}, 'Para el pasajero: ', d.channel === 'whatsapp' ? 'por WhatsApp.' : h('strong', {}, 'todavía no sale ningún mensaje real: WhatsApp no está conectado.'))),
      h('p', { class: 'hint' }, '"Entregado" aparece solo cuando WhatsApp confirma la entrega. Si un aviso falla, la reserva sigue confirmada y podés reintentar solo ese aviso.'),
      d.missing.length ? h('div', { class: 'notice warn' }, h('strong', {}, 'Falta para enviar mensajes reales:'), h('ul', {}, d.missing.map((m) => h('li', {}, m)))) : null),
    d.messages.length ? null : h('p', {}, 'Todavía no hay mensajes.'),
    d.messages.map((m) => {
      const [cls, label] = ST[m.status] || ['info', m.status];
      return h('div', { class: 'msg' },
        h('p', {}, h('strong', {}, `${m.recipient === 'driver' ? 'Para vos' : 'Para el pasajero'} · ${m.code}`), ' ', h('span', { class: `pill ${cls}` }, label),
          m.channel === 'web' ? ' · Notificación web' : m.toLabel ? ` · ${m.toLabel}` : ''),
        h('pre', {}, m.body),
        m.error ? h('p', { class: 'field-error' }, m.error) : null,
        m.status === 'failed' ? h('button', {
          type: 'button', class: 'btn-small',
          onclick: async (e) => { e.currentTarget.disabled = true; await api(`/api/chofer/mensajes/${m.id}/reintentar`, { method: 'POST' }).catch(() => {}); renderMessages(); },
        }, 'Reintentar solo este aviso') : null);
    }));
}


// ───────── Notificaciones web ─────────
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function swRegistration() {
  return navigator.serviceWorker.register('/chofer-sw.js', { scope: '/chofer' });
}

async function currentSubscription() {
  if (!pushSupported) return null;
  const reg = await swRegistration();
  return reg.pushManager.getSubscription();
}

async function pushCard() {
  const box = h('section', { class: 'card push-card', 'aria-live': 'polite' });
  const title = h('h2', { class: 'push-title' }, 'Avisos de nuevas reservas');
  const draw = async (msg) => {
    if (window.__pages) {
      fill(box, title, h('p', {}, 'En la vista previa no se pueden activar notificaciones. En la página publicada, el chofer las activa acá con un toque.'));
      return;
    }
    if (!pushSupported) {
      fill(box, title, isIOS && !standalone
        ? h('p', {}, 'En iPhone: tocá el botón Compartir y después "Agregar a inicio". Abrí el panel desde ese ícono y vas a poder activar los avisos acá.')
        : h('p', {}, 'Este navegador no permite notificaciones. Probá con Chrome en Android o con Safari en iPhone (agregando el panel a la pantalla de inicio).'));
      return;
    }
    if (Notification.permission === 'denied') {
      fill(box, title, h('p', {}, 'Las notificaciones están bloqueadas para este sitio. Habilitalas en la configuración del navegador (permisos del sitio) y volvé a entrar.'));
      return;
    }
    let sub = null;
    try { sub = await currentSubscription(); } catch { /* sin service worker */ }
    if (sub) {
      fill(box, title,
        h('p', {}, h('span', { class: 'pill ok' }, 'Activados en este celular'), ' Te llega una notificación cada vez que se confirma un viaje, aunque tengas el panel cerrado.'),
        msg ? h('p', { class: 'hint' }, msg) : null,
        h('div', { class: 'btns-inline' },
          h('button', { type: 'button', class: 'btn-small', onclick: test }, 'Enviar una prueba'),
          h('button', { type: 'button', class: 'btn-small btn-link', onclick: off }, 'Desactivar')));
    } else {
      fill(box, title,
        h('p', {}, 'Activá los avisos para que te llegue una notificación al celular con cada reserva pagada. Es gratis y no necesita WhatsApp.'),
        msg ? h('p', { class: 'field-error' }, msg) : null,
        h('button', { type: 'button', class: 'btn-primary', onclick: on }, 'Activar avisos en este celular'));
    }
  };
  async function on(e) {
    e.currentTarget.disabled = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return draw('Para recibir avisos tenés que tocar "Permitir".');
      const { publicKey } = await api('/api/chofer/push');
      const reg = await swRegistration();
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
      await api('/api/chofer/push/suscribir', { method: 'POST', body: { subscription: sub.toJSON(), device: navigator.userAgent.slice(0, 120) } });
      await api('/api/chofer/push/prueba', { method: 'POST' }).catch(() => {});
      draw('Listo. Te mandamos una notificación de prueba.');
    } catch (err) {
      draw(`No se pudieron activar: ${err.message}`);
    }
  }
  async function test() {
    const r = await api('/api/chofer/push/prueba', { method: 'POST' }).catch((err) => ({ error: err.message }));
    draw(r.error ? r.error : r.delivered ? 'Notificación de prueba enviada.' : 'No se pudo entregar. Desactivá y volvé a activar los avisos.');
  }
  async function off() {
    const sub = await currentSubscription().catch(() => null);
    if (sub) {
      await api('/api/chofer/push/baja', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    draw();
  }
  await draw();
  return box;
}

if (pushSupported) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'nueva-reserva' && (view === 'hoy' || view === 'agenda' || view === 'mensajes')) render();
  });
}

// ───────── Login ─────────
function renderLogin(demoPassword) {
  const err = h('p', { class: 'field-error', id: 'pw-error', hidden: true });
  const pw = h('input', { type: 'password', id: 'pw', autocomplete: 'current-password', 'aria-describedby': 'pw-error' });
  main.replaceChildren(
    h('h1', {}, 'Ingresar al panel'),
    h('form', {
      class: 'card',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('/api/chofer/login', { method: 'POST', body: { password: pw.value } });
          render();
        } catch (ex) { err.hidden = false; err.textContent = ex.message; pw.setAttribute('aria-invalid', 'true'); pw.focus(); }
      },
    },
    h('label', { for: 'pw' }, 'Contraseña'), pw, err,
    demoPassword ? h('p', { class: 'hint' }, 'Demostración: la contraseña es demo1234') : null,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn-primary' }, 'Ingresar'))),
  );
  pw.focus();
}

async function render() {
  try {
    const me = await api('/api/chofer/me');
    if (!me.authenticated) return renderLogin(me.demoPassword);
    const fn = { hoy: renderToday, agenda: renderAgenda, nuevo: renderNewTrip, horarios: renderHours, ajustes: renderSettings, revisar: renderReview, mensajes: renderMessages }[view] || renderToday;
    await fn();
  } catch (e) {
    if (e.status === 401) return renderLogin();
    main.replaceChildren(errorBox(e));
  }
}

async function start() {
  config = await api('/api/config');
  document.title = `Panel del chofer · ${config.businessName}`;
  $('#business-name').textContent = config.businessName;
  const banner = demoBanner(config.demo);
  if (banner) $('#banner').replaceChildren(banner);
  render();
}
start();
