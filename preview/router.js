// Enrutador de la vista previa: simula la navegación entre páginas dentro de un solo documento
// y conecta las páginas reales (app.js, chofer.js, pago.js) con el servidor simulado.
import { mockFetch, seed } from './mock.js';

let path = '/';
let search = '';
const timers = new Set();
const shell = document.getElementById('app-root').innerHTML;

window.__setTimeout = (fn, ms, ...args) => {
  const id = setTimeout(() => { timers.delete(id); fn(...args); }, ms);
  timers.add(id);
  return id;
};
window.__clearTimeout = (id) => { timers.delete(id); clearTimeout(id); };
window.__fetch = (u, o) => (String(u).startsWith('/api/') ? mockFetch(String(u), o) : fetch(u, o));
window.__alert = (m) => console.warn(m);
window.__confirm = () => true;

function setUrl(url) {
  const u = new URL(url, 'https://vista-previa.local' + path);
  path = u.pathname;
  search = u.search;
}
function navigate(url) {
  setUrl(url);
  boot();
}
window.__hist = {
  pushState(_s, _t, url) { if (url) setUrl(url); },
  replaceState(_s, _t, url) { if (url) setUrl(url); },
  back() {},
};
window.__loc = {
  get pathname() { return path; },
  get search() { return search; },
  get hash() { return ''; },
  get href() { return path + search; },
  set href(u) { navigate(u); },
  assign(u) { navigate(u); },
  reload() { boot(); },
};

function boot() {
  for (const id of timers) clearTimeout(id);
  timers.clear();
  const root = document.getElementById('app-root');
  root.innerHTML = shell;
  const page = path.startsWith('/chofer') ? 'chofer' : path.startsWith('/demo/pago/') ? 'pago' : 'app';
  document.querySelector('.topbar .tag').textContent = page === 'chofer' ? 'Agenda privada' : 'Viajes privados en auto';
  for (const b of document.querySelectorAll('[data-go]')) b.setAttribute('aria-current', b.dataset.go === (page === 'chofer' ? 'chofer' : 'pasajero') ? 'page' : 'false');
  try { location.hash = page === 'chofer' ? 'chofer' : ''; } catch { /* sin hash */ }
  window.__pages[page]();
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) {
    e.preventDefault();
    try { sessionStorage.removeItem('reserva-v1'); } catch { /* */ }
    navigate(go.dataset.go === 'chofer' ? '/chofer' : '/');
    return;
  }
  const a = e.target.closest('a[href^="/"]');
  if (a) {
    e.preventDefault();
    navigate(a.getAttribute('href'));
  }
});

try { sessionStorage.removeItem('reserva-v1'); } catch { /* */ }
seed().then(() => navigate(location.hash === '#chofer' ? '/chofer' : '/'));
