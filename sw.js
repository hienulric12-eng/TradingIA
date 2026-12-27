const C = 'tia-v2.2', FILES = ['./', 'index.html', 'app.js?v=2.2', 'engine.js?v=2.2', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('tia-') && n !== C).map(n => caches.delete(n)))).then(() => self.clients.claim())));
/* réseau d'abord, cache en secours ; les données de marché ne sont jamais mises en cache */
self.addEventListener('fetch', e => { if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; }).catch(() => caches.match(e.request))); });
