// Simulador del checkout. Cada botón crea un pago de prueba y dispara el mismo procesamiento
// del lado del servidor que usaría una notificación real de Mercado Pago.
import { api, h, $ } from '../ui.js';

const main = $('#contenido');
const id = location.pathname.split('/').pop();

async function start() {
  let chk;
  try {
    chk = await api(`/api/demo/checkout/${encodeURIComponent(id)}`);
  } catch (e) {
    main.replaceChildren(h('p', {}, e.message));
    return;
  }
  const out = h('div', { 'aria-live': 'polite' });
  const pay = async (outcome, { notifyTimes = 1, stay = false } = {}) => {
    main.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const r = await api(`/api/demo/checkout/${encodeURIComponent(id)}`, { method: 'POST', body: { outcome, notifyTimes } });
      if (stay) {
        out.replaceChildren(h('div', { class: 'notice ok' },
          h('strong', {}, 'Pago aprobado y página cerrada.'),
          h('p', {}, `El servidor procesó la notificación (${r.results.join(', ')}) sin que el pasajero volviera. Abrí el enlace de la reserva para comprobar que quedó confirmada.`),
          h('a', { class: 'btn btn-block', href: chk.returnUrl }, 'Ver la reserva')));
        return;
      }
      location.href = `${chk.returnUrl}&volvio=1`;
    } catch (e) {
      out.replaceChildren(h('div', { class: 'notice err' }, e.message));
      main.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };
  main.replaceChildren(
    h('h1', {}, 'Mercado Pago (simulado)'),
    h('p', {}, `Reserva ${chk.code}`),
    h('div', { class: 'card big-status' }, h('p', {}, 'Total a pagar'), h('p', { class: 'code' }, chk.amountLabel)),
    h('p', {}, 'Elegí qué resultado querés simular:'),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn-primary', onclick: () => pay('approve') }, 'Pagar: pago aprobado'),
      h('button', { type: 'button', class: 'btn-block', onclick: () => pay('pending') }, 'Pago pendiente de acreditación'),
      h('button', { type: 'button', class: 'btn-block', onclick: () => pay('reject') }, 'Pago rechazado'),
      h('button', { type: 'button', class: 'btn-block', onclick: () => pay('approve', { stay: true }) }, 'Aprobado, pero el pasajero cierra la página'),
      h('button', { type: 'button', class: 'btn-block', onclick: () => pay('approve', { notifyTimes: 2 }) }, 'Aprobado con notificación repetida (2 veces)'),
      h('a', { class: 'btn btn-link', href: chk.returnUrl }, 'Volver sin pagar')),
    out,
  );
}
start();
