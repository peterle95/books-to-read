const CACHE = 'reading-plan-__VERSION__-sync-v1';
const ASSETS = ['./', './index.html', './style.css', './android-native.css', './android-calendar.css', './assets/android/Roboto-Regular.woff2', './assets/android/ic-menu-manage-api35-xxhdpi.png', './assets/android/LICENSE-Apache-2.0.txt', './assets/android/THIRD-PARTY-NOTICES.md', './schedule.js', './projection.js', './quarter.js', './bundle-validator.js', './bundle-export.js', './history.js', './android-controls.js', './android-calendar.js', './app.js', './editor.js', './csv.js', './charts.js', './manifest.webmanifest', './icon-v2-192.png', './icon-v2-512.png', './icon-v2-maskable-512.png'];

ASSETS.push('./reader-storage.js', './schedule-revisions.js', './plan-history-board.js', './sync-service.js', './sync-merge.js', './legacy-recovery.js', './sync.js');
ASSETS.push('./partner-view.js', './partner-frame.js', './partner-view.css');
ASSETS.push('./password-setup.js', './startup.js');
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith('reading-plan-') && key !== CACHE).map((key) => caches.delete(key))
    )),
    self.clients.claim(),
  ]));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  let cachedRequest = event.request;
  // The isolated history flag is read from the navigation URL, not from a
  // different shell. Reuse the cached shell on offline restart.
  if (event.request.mode === 'navigate' && url.search === '?test-plan-history=1'
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    url.search = '';
    cachedRequest = url.href;
  }
  event.respondWith(caches.match(cachedRequest).then((cached) => cached || fetch(event.request)));
});
