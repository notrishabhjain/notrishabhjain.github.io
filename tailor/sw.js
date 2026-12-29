// Tailor service worker: works offline after the first visit.
// Everything is network-first (so every update arrives the first time you are online) and falls
// back to the saved copy when offline.
const CACHE = 'tailor-v13';
const CORE = [
  './', 'index.html', 'app.css', 'manifest.webmanifest',
  'data/profile.json', 'data/rules.json', 'data/skills.txt',
  "js/ai.js",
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
  "js/score.js",
  "js/taxonomy.js",
  "js/text.js",
  "js/weave.js",
  'icons/icon-192.png', 'icons/icon-512.png',
  '../favicon.png',
  '../assets/rj/tokens.css', '../assets/rj/look.css', '../assets/rj/components.css', '../assets/rj/ui.js', '../assets/js/display.js', '../assets/css/display.css', '../assets/rj/fonts/inter-latin.woff2'
];
self.addEventListener('install', e => {
  // cache:'reload' skips the browser's HTTP cache so a new version never saves old files
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => fetch(new Request(u, { cache: 'reload' })).then(r => r.ok && c.put(u, r)).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('tailor-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); }
    return r;
  }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
