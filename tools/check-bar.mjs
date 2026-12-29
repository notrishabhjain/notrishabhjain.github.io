// Scrolls every page that starts with a colour hero and checks that the words and icons in the floating bar can be read
// at each step, measured against the pixels behind them; phone, tablet and desktop, both themes.
// Usage: NODE_PATH=$(npm root -g) node tools/check-bar.mjs   (needs Playwright; prints `ok` or the problems)
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = process.env.ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');

const walk = (d) => readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => e.name.startsWith('.') || (d === '.' && e.name === 'design') ? [] :
  e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') ? [join(d, e.name)] : []);
const pages = walk('.').filter((f) => /class="[^"]*\brj-nav--on-hero\b/.test(readFileSync(join(root, f), 'utf8')));
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = createServer((q, s) => {
  let f = join(root, normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!f.startsWith(root) || !existsSync(f)) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); s.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

/* what is in the bar now: words need 4.5:1, icons 3:1 */
const read = () => [...document.querySelectorAll('.rj-nav :is(.rj-brand, li a, .rj-icon-btn, .rj-menu-btn)')].filter((e) => e.checkVisibility()).map((e) => {
  const icon = !e.innerText.trim(), r = e.getBoundingClientRect(); let q = r;
  if (!icon) { const w = document.createTreeWalker(e, 4); while (w.nextNode()) if (w.currentNode.data.trim() && !w.currentNode.parentElement.closest('.rj-brand-mark')) { const g = document.createRange(); g.selectNodeContents(w.currentNode); q = g.getBoundingClientRect(); } }
  return { name: e.textContent.trim() || e.getAttribute('aria-label'), color: getComputedStyle(e).color, need: icon ? 3 : 4.5, x: q.x, y: q.y, w: q.width, h: q.height };
});
/* worst contrast between each colour and the picture behind it */
const compare = async ({ png, items }) => {
  const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()), x = new OffscreenCanvas(img.width, img.height).getContext('2d'); x.drawImage(img, 0, 0);
  const lum = (c) => { const f = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  return items.map((i) => {
    const f = lum(i.color.match(/[\d.]+/g).slice(0, 3).map(Number)); let worst = 99;
    for (let a = 0.05; a < 1; a += 0.15) for (const b of [0.3, 0.5, 0.7]) {
      const l = lum([...x.getImageData(Math.round(i.x + i.w * a), Math.round(i.y + i.h * b), 1, 1).data].slice(0, 3)); worst = Math.min(worst, (Math.max(f, l) + 0.05) / (Math.min(f, l) + 0.05));
    }
    return { ...i, worst };
  });
};
const found = new Map(); let seen = 0;
const browser = await chromium.launch();
const jobs = pages.flatMap((f) => ['light', 'dark'].flatMap((theme) => [390, 820, 1280].map((width) => [f, theme, width])));
await Promise.all(Array.from({ length: 6 }, async () => {
  while (jobs.length) {
    const [f, theme, width] = jobs.shift(), ctx = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
    await ctx.addInitScript((t) => localStorage.setItem('rj-theme', t), theme);
    await ctx.addInitScript((l) => ['colour', 'text', 'space'].forEach((k, i) => l[i] && localStorage.setItem('rj-' + k, l[i])), (process.env.LOOK || '').split(','));
    const p = await ctx.newPage(), lab = await ctx.newPage(); await p.goto(`http://127.0.0.1:${server.address().port}/${f}`);
    await p.evaluate(() => document.fonts.ready);
    const end = await p.evaluate(() => Math.min(document.documentElement.scrollHeight - innerHeight, document.querySelector('.rj-hero').getBoundingClientRect().bottom + 200));
    for (const y of [0, 12, 24, 25, ...Array.from({ length: Math.ceil(end / 60) }, (_, i) => (i + 1) * 60)]) {
      await p.evaluate((v) => new Promise((r) => { scrollTo(0, v); requestAnimationFrame(() => requestAnimationFrame(r)); }), y);
      const items = await p.evaluate(read); seen += items.length;
      const hide = await p.addStyleTag({ content: '.rj-nav :is(.rj-brand,li a,.rj-icon-btn,.rj-menu-btn){color:transparent!important}' });
      const png = (await p.screenshot({ clip: { x: 0, y: 0, width, height: 90 }, scale: 'css' })).toString('base64'); await hide.evaluate((e) => e.remove());
      for (const i of await lab.evaluate(compare, { png, items })) if (i.worst < i.need) { const k = `${f} ${theme} ${width}px: "${i.name}"`, o = found.get(k); if (!o || i.worst < o.w) found.set(k, { w: i.worst, y }); }
    }
    await ctx.close();
  }
}));
await browser.close(); server.close();
if (!seen) found.set('nothing was checked', { w: 0, y: 0 });
console.log(found.size ? [...found].map(([k, v]) => `${k} contrast ${v.w.toFixed(2)} after scrolling ${v.y}px`).join('\n') : `ok: ${seen} words and icons on ${pages.length} pages`);
process.exit(found.size ? 1 : 0);
