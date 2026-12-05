// Guía para pasajeros nuevos: cinco pasos cortos que explican cómo reservar.
// No se abre sola: la primera vez se ofrece en una tarjeta chica ("Ver cómo funciona" / "Saltar")
// y siempre se puede abrir con el botón "Ayuda" del encabezado.
import { h } from './ui.js';

const SEEN_KEY = 'guia-pasajero-v1';

const seen = () => { try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; } };
const markSeen = () => { try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* sin almacenamiento */ } };

// Ilustraciones: versiones en miniatura de cada pantalla, con los mismos colores de la página.
function artCalendar() {
  const days = [
    ['1', 'past'], ['2', 'past'], ['3', 'av'], ['4', 'av sel'], ['5', 'av'], ['6', 'closed'], ['7', 'av'],
    ['8', 'av'], ['9', 'full'], ['10', 'av'], ['11', 'av'], ['12', 'av'], ['13', 'closed'], ['14', 'av'],
  ];
  return h('div', { class: 'tut-art tut-cal', 'aria-hidden': 'true' },
    ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'].map((d) => h('span', { class: 'dow' }, d)),
    days.map(([n, c]) => h('span', { class: `d ${c}` }, n, c.startsWith('av') ? h('i', {}, '●') : c === 'full' ? h('i', {}, '✕') : null)));
}

function artAddresses() {
  const field = (label, value, dot) => h('div', { class: 'tut-field' },
    h('span', { class: 'lbl' }, label),
    h('span', { class: 'val' }, h('b', { class: `pin ${dot}` }), value));
  return h('div', { class: 'tut-art tut-addr', 'aria-hidden': 'true' },
    field('¿Dónde te buscamos?', 'San Martín 100, Ituzaingó', 'a'),
    field('¿A dónde vas?', 'Belgrano 100, Ramos Mejía', 'b'),
    h('div', { class: 'tut-list' }, h('span', {}, 'Belgrano 100'), h('small', {}, 'Ramos Mejía, La Matanza')));
}

function artRouteAndTime() {
  return h('div', { class: 'tut-art tut-route', 'aria-hidden': 'true' },
    h('div', { class: 'tut-opt sel' }, h('b', {}, 'Por calles internas · 23 min'), h('span', {}, 'Sin peaje · Total $10.800')),
    h('div', { class: 'tut-opt' }, h('b', {}, 'Por autopista · 21 min'), h('span', {}, 'Con peaje · Total $12.600')),
    h('div', { class: 'tut-slots' }, ['08:30', '09:00', '09:30', '10:00'].map((t, i) => h('span', { class: i === 1 ? 'sel' : '' }, t))));
}

function artReview(holdMin) {
  const row = (a, b, cls = '') => h('div', { class: `tut-row ${cls}` }, h('span', {}, a), h('span', {}, b));
  return h('div', { class: 'tut-art tut-review', 'aria-hidden': 'true' },
    row('Te buscamos a las', '09:00 h'),
    row('Viaje', '$10.800'),
    row('Peajes', 'Sin peajes'),
    row('Total a pagar', '$10.800', 'total'),
    h('span', { class: 'tut-btn' }, 'Pagar y reservar'),
    h('small', {}, `Tu horario queda guardado ${holdMin} minutos mientras pagás.`));
}

function artDone() {
  return h('div', { class: 'tut-art tut-done', 'aria-hidden': 'true' },
    h('span', { class: 'tut-check' }, '✓'),
    h('b', {}, 'Tu viaje está reservado'),
    h('span', { class: 'tut-code' }, 'Código 74KTD3'));
}

function steps(config) {
  const hold = config?.holdMin || 15;
  return [
    {
      title: 'Elegí el día',
      text: 'Tocá un día del calendario. Los días con ● tienen lugar; los que tienen ✕ ya están completos. Después tocá "Seguir".',
      art: artCalendar,
    },
    {
      title: 'Contanos el recorrido',
      text: 'Escribí la calle y el número de donde te buscamos y de a dónde vas, y tocá la dirección correcta en la lista que aparece. Las vas a ver marcadas en el mapa.',
      art: artAddresses,
    },
    {
      title: 'Elegí el camino y la hora',
      text: 'Si hay dos caminos (por ejemplo, autopista con peaje o calles internas), cada uno muestra su tiempo y su precio. Después tocá la hora en que querés que te busquen: solo aparecen horarios que el chofer puede cumplir.',
      art: artRouteAndTime,
    },
    {
      title: 'Revisá y pagá',
      text: `Mirá el resumen y si algo está mal tocá "Cambiar". Elegí cuántos pasajeros viajan, dejá tu celular y, si querés, pegá el link de tu playlist para el viaje. Pagás con Mercado Pago; mientras pagás, tu horario queda guardado ${hold} minutos.`,
      art: () => artReview(hold),
    },
    {
      title: '¡Listo!',
      text: 'Cuando se acredita el pago, tu viaje queda confirmado y ves tu código de reserva. Guardá esa página: ahí podés ver tu viaje cuando quieras.',
      art: artDone,
    },
  ];
}

/** Abre la guía. Al cerrarla queda marcada como vista. */
export function openTutorial(config) {
  document.querySelector('dialog.tutorial')?.remove();
  const list = steps(config);
  let i = 0;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const counter = h('p', { class: 'tut-count', 'aria-live': 'polite' });
  const stage = h('div', { class: 'tut-stage' });
  const dots = h('div', { class: 'tut-dots', 'aria-hidden': 'true' }, list.map(() => h('span')));
  const back = h('button', { type: 'button', class: 'btn-block tut-back', onclick: () => show(i - 1, -1) }, 'Anterior');
  const next = h('button', { type: 'button', class: 'btn-primary tut-next', onclick: () => (i === list.length - 1 ? close() : show(i + 1, 1)) });
  const dlg = h('dialog', { class: 'tutorial', 'aria-labelledby': 'tut-title', 'aria-describedby': 'tut-text' },
    h('div', { class: 'tut-head' },
      h('div', {}, h('p', { class: 'tut-kicker' }, 'Cómo reservar'), counter),
      h('button', { type: 'button', class: 'tut-close', 'aria-label': 'Cerrar la guía', onclick: () => close() }, '✕')),
    stage,
    h('div', { class: 'tut-foot' }, dots, h('div', { class: 'tut-actions' }, back, next)));

  function show(n, dir = 0) {
    i = Math.max(0, Math.min(list.length - 1, n));
    const s = list[i];
    const panel = h('div', { class: `tut-panel${!reduce && dir ? (dir > 0 ? ' in-next' : ' in-prev') : ''}` },
      s.art(),
      h('h2', { id: 'tut-title' }, s.title),
      h('p', { id: 'tut-text', class: 'tut-text' }, s.text));
    stage.replaceChildren(panel);
    counter.textContent = `Paso ${i + 1} de ${list.length}`;
    stage.scrollTop = 0;
    [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
    back.hidden = i === 0;
    next.textContent = i === list.length - 1 ? 'Empezar a reservar' : 'Siguiente';
    next.focus({ preventScroll: true });
  }

  function close() {
    markSeen();
    if (dlg.open) dlg.close();
  }
  dlg.addEventListener('close', () => {
    markSeen();
    dlg.remove();
    document.querySelector('.help-btn')?.focus({ preventScroll: true });
    document.querySelector('.tut-invite')?.remove();
  });
  // Tocar fuera de la guía también la cierra.
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  // Deslizar con el dedo para pasar de paso.
  let x0 = null;
  stage.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 50) show(i + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') show(i + 1, 1);
    if (e.key === 'ArrowLeft') show(i - 1, -1);
  });

  document.body.append(dlg);
  dlg.showModal();
  show(0);
}

/** Botón "¿Cómo funciona?" del encabezado. */
export function setupTutorial(config) {
  const bar = document.querySelector('.topbar .wrap');
  if (bar && !bar.querySelector('.help-btn')) {
    bar.append(h('button', { type: 'button', class: 'help-btn', 'aria-label': '¿Cómo funciona? Guía para reservar', onclick: () => openTutorial(config) },
      h('span', { class: 'help-q', 'aria-hidden': 'true' }, '?'),
      h('span', { class: 'help-long' }, '¿Cómo funciona?'),
      h('span', { class: 'help-short', 'aria-hidden': 'true' }, 'Ayuda')));
  }
}

/**
 * Tarjeta chica que ofrece la guía la primera vez, sin tapar la página.
 * "Saltar" la oculta para siempre en ese teléfono; null si ya la vio o la salteó.
 */
export function tutorialInvite(config) {
  if (seen()) return null;
  const card = h('aside', { class: 'tut-invite', 'aria-label': 'Guía para reservar' },
    h('p', {}, h('strong', {}, '¿Es tu primera vez?'), ' Te mostramos cómo se reserva en 5 pasos cortos.'),
    h('div', { class: 'tut-invite-actions' },
      h('button', { type: 'button', class: 'btn-small', onclick: () => openTutorial(config) }, 'Ver cómo funciona'),
      h('button', { type: 'button', class: 'btn-link', onclick: () => { markSeen(); card.remove(); } }, 'Saltar')));
  return card;
}
