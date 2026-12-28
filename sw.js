// Service worker: cache-first para el shell de la app. Los datos nunca se precachean
// (data/seed.json es opcional y va directo a la red); la API de GitHub (otro origen) no se toca.

const VERSION = 'v39';
const CACHE = `finanzas-shell-${VERSION}`;

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './vendor/chart.umd.min.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './js/app.js',
  './js/model.js',
  './js/format.js',
  './js/store.js',
  './js/sync.js',
  './js/analytics.js',
  './js/alerts.js',
  './js/categorizer.js',
  './js/trm.js',
  './js/recurring.js',
  './js/bancolombia.js',
  './js/ontop.js',
  './js/demo.js',
  './js/ui/components.js',
  './js/ui/monthfield.js',
  './js/ui/reconcile.js',
  './js/upcoming.js',
  './js/ui/upcoming.js',
  './js/ui/tools.js',
  './js/ui/charts.js',
  './js/ui/home.js',
  './js/ui/transactions.js',
  './js/ui/budget.js',
  './js/ui/wishlist.js',
  './js/ui/loans.js',
  './js/ui/usd.js',
  './js/ui/analysis.js',
  './js/ui/settings.js',
  './js/ui/quickadd.js',
  './js/ui/mailinbox.js',
  './js/ui/planning.js',
  './js/ui/wealth.js',
  './js/ui/storage.js',
];

self.addEventListener('install', (event) => {
  // cache:'reload' salta la caché HTTP del navegador (GitHub Pages sirve con max-age=600): sin esto
  // la versión nueva podría precachear archivos viejos y mezclar módulos de dos versiones.
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('finanzas-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Solo GET del mismo origen; todo lo demás (API de GitHub, POST) pasa directo a la red.
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // Datos (seed opcional o archivos privados): siempre red, nunca caché.
  if (/\/(data|private)\//.test(url.pathname)) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()));
    }),
  );
});
