// deadjams service worker: keeps the app itself available offline and opening instantly.
// Music and set lists always come straight from the network (never cached here). Photos in photos/ are saved after first use.
const CACHE = 'deadjams-2026.12.30.36';
const SHELL = ['./', './index.html', './app.css?v=2026.12.30.36', './app.js?v=2026.12.30.36', './manifest.webmanifest', './icon-192.png?v=2', './apple-touch-icon.png?v=2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  // The page: try the network first so updates show up, fall back to the saved copy offline
  if (req.mode === 'navigate'){
    e.respondWith(fetch(req).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put('./index.html', copy)); return r; })
      .catch(() => caches.match('./index.html')));
    return;
  }
  // App files and fonts: saved copy first, refreshed in the background
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) return;   // lists are saved by the app itself
  const isShell = url.origin === location.origin;
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (isShell || isFont){
    const fixed = url.searchParams.has('v') || url.hostname === 'fonts.gstatic.com';   // never changes at this address, so never download it twice
    e.respondWith(caches.match(req).then(hit => {
      if (hit && fixed) return hit;
      const net = fetch(req).then(r => { if (r.ok || r.type === 'opaque'){ const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return r; }).catch(() => hit);
      return hit || net;
    }));
  }
  // Everything else (archive.org audio and data) goes straight to the network
});
