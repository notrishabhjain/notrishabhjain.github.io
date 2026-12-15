// Tailor service worker: works offline after the first visit.
// Pages and data are network-first (so profile updates arrive), everything else cache-first.
const CACHE = 'tailor-v1';
const CORE = [
  './', 'index.html', 'app.css', 'manifest.webmanifest',
  'data/profile.json', 'data/rules.json', 'data/skills.txt',
  "js/app.js",
  "js/ats.js",
  "js/compose.js",
  "js/docx.js",
  "js/engine.js",
  "js/grammar.js",
  "js/jd.js",
  "js/match.js",
  "js/pdf.js",
  "js/realize.js",
  "js/taxonomy.js",
  "js/text.js",
  'icons/icon-192.png', 'icons/icon-512.png',
  '../favicon.png',
  '../assets/fonts/fraunces-latin.woff2', '../assets/fonts/intertight-latin.woff2',
  '../assets/fonts/plexmono400-latin.woff2', '../assets/fonts/plexmono500-latin.woff2'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('tailor-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const fresh = req.mode === 'navigate' || /\/data\/|\.html$|\/$/.test(new URL(req.url).pathname);
  if (fresh) {
    e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); return r; })
      .catch(() => caches.match(req).then(r => r || caches.match('index.html'))));
  } else {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(n => { const c = n.clone(); caches.open(CACHE).then(x => x.put(req, c)); return n; })));
  }
});
