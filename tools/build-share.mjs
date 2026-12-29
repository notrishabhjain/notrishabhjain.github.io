// node tools/build-share.mjs
// Rebuilds assets/share/: the link-preview image for the site and, for each case study, a preview
// image and a one-page PDF. Everything is read from the case pages, so run it after editing one.
// Needs Playwright (any recent version); the site itself does not.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const { chromium } = createRequire(import.meta.url)('playwright');
const CASES = [
  ['commission-case-platform', 'commission-platform'], ['representation-platform', 'representation-platform'],
  ['clean-energy-certification', 'clean-energy'], ['wind-portfolio', 'wind-portfolio'], ['national-registry', 'national-registry']
];
const font = readFileSync(join(root, 'assets/rj/fonts/inter-latin.woff2')).toString('base64');
const css = `@font-face{font-family:H;font-weight:100 900;src:url(data:font/woff2;base64,${font}) format('woff2')}
*{box-sizing:border-box;margin:0}body{font-family:H,sans-serif;color:#1E1A22;-webkit-print-color-adjust:exact;print-color-adjust:exact}`;
const COLOUR = { vermilion: ['#9A3320', '#BA5524', '#A63A24', '#FBE7E0'], indigo: ['#5C4CC2', '#372A86', '#4F40B5', '#EAE7FB'], bronze: ['#9A6408', '#6E4606', '#7A4E08', '#F7EAD2'], green: ['#2B7A42', '#19502E', '#23693A', '#E1F1E5'], blue: ['#2B4A80', '#4C6DA3', '#2F4F8A', '#E4EAF6'] };
const all = (h, re) => [...h.matchAll(re)];
const strip = (x) => (x || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const one = (h, re) => (h.match(re) || [])[1] || '';

function read(slug) {
  const h = readFileSync(join(root, 'work', slug, 'index.html'), 'utf8');
  const sec = (re) => { const m = all(h, /<section class="[^"]*" id="s-[^"]*"><h2>([^<]*)<\/h2>([\s\S]*?)<\/section>/g).find(x => re.test(x[1])); return m ? m[2] : ''; };
  return {
    slug, eyebrow: strip(one(h, /<p class="rj-label rj-label--accent">([\s\S]*?)<\/p>/)).replace(/^Case study · /, ''),
    h1: strip(one(h, /<h1[^>]*>([\s\S]*?)<\/h1>/)), lead: strip(one(h, /<p class="rj-lead">([\s\S]*?)<\/p>/)),
    facts: all(h, /<div><dt>([^<]*)<\/dt><dd>(?:<b>([\s\S]*?)<\/b>)?([\s\S]*?)<\/dd><\/div>/g).filter(m => m[2]).slice(0, 4).map(m => [m[1], strip(m[2]), strip(m[3])]),
    tiles: all(h, /<div class="rj-figure rj-figure--big"><b>([\s\S]*?)<\/b><span>([\s\S]*?)<\/span>/g).slice(0, 4).map(m => [strip(m[1]), strip(m[2])]),
    moves: all(sec(/^Three decisions/), /<h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p><p class="rj-cost"><b>([\s\S]*?)<\/b>([\s\S]*?)<\/p>/g).map(m => [strip(m[1].replace(/<i>.*?<\/i>/, '')), strip(m[2]), strip(m[3]), strip(m[4])]),
    ba: all(sec(/^Before and after/), /<th scope="row">([\s\S]*?)<\/th><td[^>]*>([\s\S]*?)<\/td><td[^>]*>([\s\S]*?)<\/td>/g).map(m => m.slice(1, 4).map(strip)),
    colour: COLOUR[one(h, /<body class="rj case rj-hue-(\w+)"/)], art: one(h, /(<svg class="art[^"]*"[\s\S]*?<\/svg>)/),
    lesson: all(sec(/lesson/i), /<p(?: class="rj-quote")?>([\s\S]*?)<\/p>/g).map(m => strip(m[1])).join(' ')
  };
}
const mark = '<span class="m">RJ</span>';
const card = ({ eyebrow, h1, tiles, colour, art }) => `<style>${css}body{width:1200px;height:630px;padding:52px 60px;background:${colour ? `linear-gradient(140deg,${colour[0]},${colour[1]})` : 'radial-gradient(85% 105% at 92% 108%,#FFB067 0,#EE6B62 36%,#A8386F 70%,#6A2A63 100%)'};color:#fff;display:flex;flex-direction:column}
.t{display:flex;align-items:center;gap:16px;font-size:23px;font-weight:600;white-space:nowrap}.m{display:grid;place-items:center;width:46px;height:46px;border-radius:50%;background:#fff;color:#7A2558;font-size:18px;font-weight:700}.t i{margin-left:auto;font-style:normal;font-weight:500}
.mid{margin:auto 0;display:grid;grid-template-columns:${art ? '1.35fr 1fr' : '1fr'};gap:44px;align-items:center}.mid svg{width:100%;height:auto;max-height:290px}h1{font-size:${art ? (h1.length > 62 ? 46 : 54) : h1.length > 62 ? 74 : 92}px;line-height:1.06;letter-spacing:-.036em;font-weight:700;text-wrap:balance;max-width:900px}
.g{display:grid;grid-template-columns:repeat(3,1fr);gap:36px}.g b{display:block;font-size:38px;letter-spacing:-.036em;font-weight:700;line-height:1.1;white-space:nowrap}.g span{display:block;font-size:20px;line-height:1.3;margin-top:4px}</style>
<div class="t">${mark}Rishabh Jain, Applied AI Project Manager<i>${eyebrow}</i></div><div class="mid"><h1>${h1}</h1>${art || ''}</div><div class="g">${tiles.slice(0, 3).map(([a, b]) => `<div><b>${a}</b><span>${b}</span></div>`).join('')}</div>`;
const page = (c) => `<style>${css}@page{size:A4;margin:0}body{width:210mm;height:297mm;padding:13mm 14mm;font-size:10.4pt;line-height:1.45;display:flex;flex-direction:column;gap:5.5mm}
.top{background:linear-gradient(140deg,${c.colour[0]},${c.colour[1]});color:#fff;border-radius:7mm;padding:8mm 9mm}.top small{font-size:10pt}.top h1{font-size:25pt;line-height:1.08;letter-spacing:-.035em;margin:2.5mm 0 3mm;text-wrap:balance}.top p{max-width:150mm}
.row{display:grid;grid-template-columns:repeat(4,1fr);gap:4mm}.row small{color:#5E5866;display:block}.row b{display:block;line-height:1.3}.row span{color:#5E5866;font-size:9.4pt;line-height:1.35;display:block}
.n>div{background:#F5F3F6;border-radius:4mm;padding:4mm}.n b{font-size:16pt;letter-spacing:-.035em;line-height:1.1;color:${c.colour[2]}}
h2{font-size:13.5pt;letter-spacing:-.02em;margin-bottom:2mm}.mv{display:grid;grid-template-columns:repeat(3,1fr);gap:4mm 7mm}.mv i{display:block;font-style:normal;margin-top:1mm;font-size:9pt;line-height:1.4;color:#5E5866}.mv i b{display:inline;color:${c.colour[2]}}.ba{width:100%;border-collapse:collapse;font-size:9.4pt;line-height:1.4}.ba td,.ba th{text-align:left;padding:1.4mm 3mm 1.4mm 0;border-bottom:.3mm solid #DFDAE3;vertical-align:top}.ba th{font-weight:600;color:#5E5866;font-size:9pt}.ba td:first-child{font-weight:600;width:31%}.ba td:nth-child(2){color:#5E5866;width:31%}.mv b{display:block}.mv p{color:#443E4C;font-size:9.9pt}
.ls{background:${c.colour[3]};border-radius:5mm;padding:5mm 6mm}.f{margin-top:auto;display:flex;justify-content:space-between;color:#5E5866;font-size:9.6pt;gap:6mm}.f b{color:#1E1A22}.f span:last-child{flex:none;white-space:nowrap}</style>
<div class="top"><small>${c.eyebrow}</small><h1>${c.h1}</h1><p>${c.lead}</p></div>
<div class="row">${c.facts.map(([k, b, r]) => `<div><small>${k}</small><b>${b}</b><span>${r}</span></div>`).join('')}</div>
<div class="row n">${c.tiles.map(([a, b]) => `<div><b>${a}</b><span>${b}</span></div>`).join('')}</div>
<div><h2>Three decisions</h2><div class="mv">${c.moves.map(([a, b, k, v]) => `<div><b>${a}</b><p>${b}</p><i><b>${k}:</b> ${v}</i></div>`).join('')}</div></div>
<div><h2>Before and after</h2><table class="ba"><tr><th></th><th>Before</th><th>After</th></tr>${c.ba.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</table></div>
<div class="ls"><h2>The lesson</h2><p>${c.lesson}</p></div>
<div class="f"><span><b>Rishabh Jain</b>, Applied AI Project Manager. Delhi, open to relocation and remote.<br>Client names are generic because the work is confidential. Figures are approximate.</span><span style="text-align:right">rishabh.jain@outlook.in<br>hey@itsrj.in<br>itsrj.in/work/${c.slug}/</span></div>`;

const b = await chromium.launch();
const pg = await b.newPage({ viewport: { width: 1200, height: 630 } });
const shot = async (html, out) => { await pg.setContent(html); await pg.evaluate(() => document.fonts.ready); await pg.screenshot({ path: join(root, 'assets/share', out) }); };
await shot(card({ eyebrow: 'itsrj.in', h1: 'I deliver the platforms government and enterprise run on, and the AI inside them.', tiles: [['11+ years', 'in IT, from engineer to owner'], ['40 million', 'members on a national registry'], ['6 AI initiatives', '3 live or in use']] }), 'site.png');
for (const [slug, name] of CASES) {
  const c = read(slug);
  if (!c.h1 || !c.tiles.length || c.moves.length !== 3 || c.ba.length !== 3 || !c.lesson) throw new Error('could not read ' + slug);
  await shot(card(c), name + '-card.png');
  await pg.setContent(page(c)); await pg.evaluate(() => document.fonts.ready);
  // shrink the text a little at a time until the page fits
  for (let s = 10.4; s > 8.6 && await pg.evaluate(() => document.body.scrollHeight > document.body.clientHeight + 1); s -= 0.2) await pg.addStyleTag({ content: `body{font-size:${s}pt;gap:${s / 2 - 1}mm}.mv p{font-size:${s - 0.4}pt}.row span{font-size:${s - 0.8}pt}` });
  const pdf = await pg.pdf({ format: 'A4', printBackground: true, path: join(root, 'assets/share', name + '-one-pager.pdf') });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  console.log(slug, 'pages:', pages);
  if (pages !== 1) throw new Error(slug + ' does not fit on one page');
}
await b.close();
