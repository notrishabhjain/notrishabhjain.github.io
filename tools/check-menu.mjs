// Opens the menu on every page at phone and tablet widths, in both themes, and checks that each link
// can be read (4.5:1 against what is behind it) and tapped.
// Usage: NODE_PATH=$(npm root -g) node tools/check-menu.mjs   (needs Playwright; prints `ok` or the problems)
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const walk = (d) => readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => e.name.startsWith('.') || (d === '.' && e.name === 'design') ? [] :
  e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') ? [join(d, e.name)] : []);
const pages = walk('.').filter((f) => /class="[^"]*\brj-menu-btn\b/.test(readFileSync(join(root, f), 'utf8')));
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = createServer((q, s) => {
  let f = join(root, normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!f.startsWith(root) || !existsSync(f)) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); s.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const read = () => {
  const lum = (c) => { const f = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const rgb = (s) => { const m = s.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] ?? 1]; };
  return [...document.querySelectorAll('.rj-nav ul a')].map((a) => {
    const layers = [];
    for (let x = a; x; x = x.parentElement) { const k = rgb(getComputedStyle(x).backgroundColor); if (k[3]) layers.push(k); if (k[3] === 1) break; }
    const bg = layers.reverse().reduce((o, k) => o.map((v, i) => v * (1 - k[3]) + k[i] * k[3]), [255, 255, 255]);
    const [hi, lo] = [lum(rgb(getComputedStyle(a).color)), lum(bg)].sort((x, y) => y - x);
    const r = a.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { name: a.textContent.trim(), ratio: (hi + 0.05) / (lo + 0.05), tap: !!top && a.contains(top) };
  });
};
const problems = new Set(pages.length ? [] : ['no pages with a menu were found']); let links = 0;
const browser = await chromium.launch();
await Promise.all(['light', 'dark'].flatMap((theme) => [320, 390, 820].map(async (width) => {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  await ctx.addInitScript((t) => localStorage.setItem('rj-theme', t), theme);
  await ctx.addInitScript((l) => ['colour', 'text', 'space'].forEach((k, i) => l[i] && localStorage.setItem('rj-' + k, l[i])), (process.env.LOOK || '').split(','));
  const p = await ctx.newPage();
  for (const f of pages) {
    await p.goto(`http://127.0.0.1:${server.address().port}/${f}`);
    if (await p.getAttribute('html', 'data-theme') !== theme) problems.add(`${f}: ${theme} theme did not switch on`);
    await p.click('.rj-menu-btn'); await p.waitForTimeout(350);
    const got = await p.evaluate(read); links += got.length;
    if (!got.length) problems.add(`${f} ${width}px: no menu links`);
    for (const l of got) if (l.ratio < 4.5 || !l.tap) problems.add(`${f} ${theme} ${width}px: "${l.name}" ${l.tap ? `contrast ${l.ratio.toFixed(2)}` : 'cannot be tapped'}`);
  }
  if (process.env.SHOTS) { await p.goto(`http://127.0.0.1:${server.address().port}/index.html`); await p.click('.rj-menu-btn'); await p.waitForTimeout(350); await p.screenshot({ path: join(process.env.SHOTS, `m-${theme}-${width}.png`) }); }
  await ctx.close();
})));
await browser.close(); server.close();
console.log(problems.size ? [...problems].join('\n') : `ok: ${links} menu links on ${pages.length} pages`);
process.exit(problems.size ? 1 : 0);
