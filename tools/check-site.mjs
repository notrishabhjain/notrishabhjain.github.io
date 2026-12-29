#!/usr/bin/env node
// Checks the built pages against the rules in DESIGN.md. No dependencies, no network.
//   node tools/check-site.mjs      prints "ok" or one line per problem, and exits 1 if there are any
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const cases = readdirSync(join(root, 'work'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `work/${d.name}/index.html`);
const pages = ['index.html', '404.html', ...['work', 'experience', 'ai', 'notes', 'about', 'resume'].map((d) => `${d}/index.html`), ...cases]
  .filter((p) => !/http-equiv="refresh"/i.test(read(p)));
const problems = [];
const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];

for (const p of pages) {
  const say = (m) => problems.push(`${p}: ${m}`);
  const html = read(p).replace(/<script\b[\s\S]*?<\/script>/g, '');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  for (const d of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) say(`id "${d}" is used twice`);

  // one page title, and headings go down one level at a time
  let last = 0;
  const heads = [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/g)];
  if (heads.filter((h) => h[1] === '1').length !== 1) say('needs exactly one h1');
  for (const h of heads) {
    if (+h[1] > last + 1) say(`heading jumps from h${last} to h${h[1]}: ${h[2].replace(/<[^>]+>/g, ' ').trim().slice(0, 50)}`);
    last = +h[1];
  }

  // every table says what it is, and names its rows and columns
  for (const [t] of html.matchAll(/<table\b[\s\S]*?<\/table>/g)) {
    if (!/<caption\b[^>]*>\s*[^<\s]/.test(t)) say('table without a caption');
    if (/<th\b(?![^>]*\bscope=)/.test(t)) say('table header without a scope');
    const rows = (t.match(/<tbody>[\s\S]*<\/tbody>/) || [''])[0].match(/<tr\b[^>]*>\s*<t[hd]\b[^>]*>/g) || [];
    if (rows.some((r) => !/<th\b/.test(r))) say('table row without a row header');
  }

  // links open in place; files download; leaving the site is marked; nothing is broken
  for (const [a] of html.matchAll(/<a\b[^>]*>/g)) {
    const u = attr(a, 'href');
    if (!u) { say('link without an address'); continue; }
    if (/target=/.test(a)) say(`opens a new window: ${u}`);
    if (/\.pdf$/.test(u) && !attr(a, 'download')) say(`file link without a download name: ${u}`);
    if (/^https?:/.test(u) && !u.startsWith('https://itsrj.in') && !/external/.test(attr(a, 'rel') || '')) say(`leaves the site unmarked: ${u}`);
    if (u.startsWith('/') || u.startsWith('#')) {
      const [path, hash] = u.split('#');
      const file = path ? path.slice(1) + (path.endsWith('/') ? 'index.html' : '') : p;
      if (!existsSync(join(root, file))) say(`broken link: ${u}`);
      else if (hash && file.endsWith('.html') && !read(file).includes(`id="${hash}"`)) say(`link to a missing part: ${u}`);
    }
  }
  // a stated file size stays true
  for (const m of html.matchAll(/<a\b[^>]*href="(\/[^"]+\.pdf)"[^>]*>[^<]*?(\d+) KB/g)) {
    const kb = statSync(join(root, m[1])).size / 1024;
    if (Math.abs(kb - m[2]) > 10) say(`says ${m[2]} KB but the file is ${Math.round(kb)} KB: ${m[1]}`);
  }

  // every tab has its panel
  for (const [b] of html.matchAll(/<button\b[^>]*role="tab"[^>]*>/g)) if (!ids.includes(attr(b, 'aria-controls'))) say(`tab without a panel: ${attr(b, 'aria-controls')}`);
  if (p.startsWith('work/') && p !== 'work/index.html' && !/aria-label="Breadcrumb"/.test(html)) say('case study without a path back to Work');
}

// one design system: the website at /design/ is built from the same version as this site
for (const f of ['tokens.css', 'look.css', 'components.css', 'ui.js']) if (read(`assets/rj/${f}`) !== read(`design/rj/${f}`)) problems.push(`design/rj/${f} differs from assets/rj/${f}: build /design/ again`);

// the look people choose: every page loads it in the right order and applies it before the first paint, with the same script
{
  const first = (h) => (h.match(/<script>\(function\(h\)[\s\S]*?<\/script>/) || [''])[0], want = first(read('index.html'));
  for (const p of [...cases, ...pages, 'tailor/index.html', 'now/index.html', 'method/index.html'].filter((x, i, l) => l.indexOf(x) === i)) {
    const h = read(p), say = (m) => problems.push(`${p}: ${m}`), at = ['tokens', 'look', 'components'].map((f) => h.indexOf(`rj/${f}.css"`));
    if (at.some((n, i) => n < 0 || (i && n < at[i - 1]))) say('needs tokens.css, look.css and components.css, in this order');
    if (!want || first(h) !== want) say('does not apply the chosen look before the first paint: copy the script from index.html');
    if (h.includes('data-dialog="display"') && !(h.includes('css/display.css"') && h.indexOf('js/display.js"') > 0 && h.indexOf('js/display.js"') < h.indexOf('rj/ui.js"'))) say('Display button without its files, or display.js after ui.js');
    if (pages.includes(p) && !h.includes('data-dialog="display"')) say('no Display button');
  }
}

// Tailor draws most of its page in script; this covers its page file and its offline copy
{
  const say = (m) => problems.push(`tailor: ${m}`);
  const html = read('tailor/index.html').replace(/<script\b[\s\S]*?<\/script>/g, '');
  const js = read('tailor/js/app.js');
  if ((html.match(/<h1\b/g) || []).length !== 1) say('needs exactly one h1');
  for (const [b] of html.matchAll(/<button\b[^>]*role="tab"[^>]*>/g)) if (!html.includes(`id="${attr(b, 'aria-controls')}"`)) say('tab without a panel');
  for (const [t] of html.matchAll(/<textarea\b[^>]*>/g)) if (!/aria-label/.test(t) && !html.includes(`for="${attr(t, 'id')}"`)) say(`field without a label: ${attr(t, 'id')}`);
  for (const [b] of (html + js).matchAll(/<button\b[^>]*class="rj-icon-btn"[^>]*>/g)) if (!/aria-label=/.test(b)) say(`icon button without a name: ${b.slice(0, 70)}`);
  const saved = read('tailor/sw.js');
  for (const f of readdirSync(join(root, 'tailor/js'))) if (!saved.includes(`js/${f}`)) say(`js/${f} is missing from the offline copy in sw.js`);
}

// one spacing scale: margins, paddings and gaps are steps of 4px. Tailor's resume sheet and print
// styles copy the printed page, so they are left out
const plain = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '');
const app = plain('tailor/app.css').replace(/@media print\{[\s\S]*?\n\}/, '').split('\n').filter((l) => !/\.doc\b/.test(l)).join('\n');
for (const [name, css] of [['site.css', plain('assets/css/site.css')], ['tailor/app.css', app]]) for (const m of css.matchAll(/(?<![\w-])((?:margin|padding|gap|row-gap|column-gap)(?:-[a-z]+)*):([^;}]*)/g)) {
  for (const [, n] of m[2].matchAll(/(?<![\d.])(\d+)px/g)) if (+n > 4 && +n % 4) problems.push(`${name}: ${m[1]}:${m[2]} is off the 4px scale`);
}

console.log(problems.length ? problems.join('\n') : `ok: ${pages.length} pages and Tailor`);
process.exit(problems.length ? 1 : 0);
