// Genera preview/dist/vista-previa.html: la app completa en un solo archivo HTML que funciona
// sin servidor (datos simulados en memoria). Sirve para mostrársela al cliente desde el celular.
// Uso: node preview/build.mjs
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const define = {
  fetch: '__fetch', location: '__loc', history: '__hist', confirm: '__confirm', alert: '__alert',
  setTimeout: '__setTimeout', clearTimeout: '__clearTimeout',
};

async function bundle(entry, opts = {}) {
  const r = await esbuild.build({ entryPoints: [path.join(root, entry)], bundle: true, format: 'iife', write: false, minify: true, target: 'es2020', charset: 'utf8', ...opts });
  return r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
}

const pages = {
  app: await bundle('public/app.js', { define }),
  chofer: await bundle('public/chofer/chofer.js', { define }),
  pago: await bundle('public/demo/pago.js', { define }),
};
const router = await bundle('preview/router.js', { platform: 'browser' });
const css = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8')
  // Las fuentes se incrustan para que la vista previa no dependa de ningún servidor externo.
  .replace(/url\("https:\/\/cdn\.jsdelivr\.net\/npm\/@fontsource\/ibm-plex-sans@[\d.]+\/files\/([\w-]+\.woff2)"\)/g, (_, f) => `url("data:font/woff2;base64,${fs.readFileSync(path.join(root, 'node_modules/@fontsource/ibm-plex-sans/files', f)).toString('base64')}")`);
const logo = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8').match(/<svg class="logo"[\s\S]*?<\/svg>/)[0];

const html = `<!DOCTYPE html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#ffffff">
<title>Reservá tu viaje · vista previa</title>
<style>
${css}
.preview-bar { background: #e9ebee; color: var(--ink-2); font-size: .8125rem; padding: .5rem .75rem; display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; justify-content: center; border-bottom: 1px solid var(--line); }
.preview-bar span { flex-basis: 100%; text-align: center; }
.preview-bar .seg { display: inline-flex; background: var(--paper); border: 1px solid var(--line); border-radius: 999px; padding: 3px; }
.preview-bar button { min-height: 2.25rem; padding: .2rem .9rem; font-size: .875rem; border: none; border-radius: 999px; background: transparent; color: var(--ink-2); }
.preview-bar button[aria-current=page] { background: var(--brand); color: #fff; }
</style>
</head>
<body>
<div class="preview-bar" role="navigation" aria-label="Vista previa">
  <span>Vista previa: funciona sin servidor con datos de ejemplo; al recargar se reinicia.</span>
  <div class="seg"><button type="button" data-go="pasajero">Pasajero</button><button type="button" data-go="chofer">Panel del chofer</button></div>
</div>
<div id="app-root">
  <a class="skip" href="#contenido">Ir al contenido</a>
  <div id="banner"></div>
  <header class="topbar"><div class="wrap">${logo}<div><div class="name" id="business-name">Viajes Privados</div><div class="tag">Viajes privados en auto</div></div></div></header>
  <main id="contenido" class="wrap" tabindex="-1"><p>Cargando…</p></main>
  <footer class="site" id="footer"></footer>
</div>
<script>
window.__pages = {
  app: function () { ${pages.app} },
  chofer: function () { document.getElementById('contenido').classList.add('wide'); ${pages.chofer} },
  pago: function () { ${pages.pago} },
};
</script>
<script>${router}</script>
</body>
</html>
`;
fs.mkdirSync(path.join(root, 'preview/dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'preview/dist/vista-previa.html'), html);
console.log(`preview/dist/vista-previa.html (${Math.round(html.length / 1024)} KB)`);
