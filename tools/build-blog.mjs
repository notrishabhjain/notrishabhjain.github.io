#!/usr/bin/env node
// Turns the posts in the private `blog` repository into pages of this site, in its own design.
//   node tools/build-blog.mjs <posts repository>            writes /blog/ and adds it to the menu, home page, sitemap, feed and llms.txt
//   node tools/build-blog.mjs <posts repository> --check    writes nothing, says what is wrong in each post, exits 1 if one is held back
//   --out <folder>                                          writes into a copy of the site instead of this one
// The blog page is always there. Until there are enough posts it shows the lessons from /notes/, each linking to its lesson there.
// The pages are made while the site is published (.github/workflows/deploy.yml) and are never committed.
// A post that names a client or programme, or holds a phone number, is held back. This repository's logs are public,
// so without --check only the number of held-back posts is printed, never which one or why.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from './vendor/marked.mjs';
import { load, JSON_SCHEMA } from './vendor/js-yaml.mjs';
import { findTerms } from '../tailor/js/text.js';
import { privateNames } from './names.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2);
const check = args.includes('--check'), at = args.indexOf('--out'), out = at < 0 ? root : args[at + 1], from = args[0];
if (!from || from.startsWith('--') || !existsSync(from)) { console.error('Give the folder of the posts repository.'); process.exit(2); }
const SITE = 'https://itsrj.in', PER = 9, WORDS = 220, BIG = 1.5e6;
const PHONE = /(?<![\d.,-])(?:(?:\+|00)91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\d-])/;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (h) => h.replace(/<\/(p|li|h\d|td|th|figcaption|pre|blockquote)>/g, ' $&').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const slugOf = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const month = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/* pictures: only from the media folder, only real pictures, and without the place and camera a phone writes into them */
const mediaDir = join(from, 'media'), PICTURE = /^[\w][\w .()/-]*\.(jpe?g|png|webp|gif|avif)$/i;
const picture = (href) => { const m = /^\/?(?:blog\/)?media\/(.+)$/.exec(String(href || '')); if (!m) return null; let f; try { f = decodeURIComponent(m[1]); } catch { return null; } return PICTURE.test(f) && !f.includes('..') && existsSync(join(mediaDir, f)) ? f : null; };
const urlOf = (f) => '/blog/media/' + f.split('/').map(encodeURIComponent).join('/');
function clean(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep = [b.subarray(0, 2)]; let i = 2, turn = 1;
  while (i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda) {
    const n = b.readUInt16BE(i + 2), s = b.subarray(i, i + 2 + n), k = b[i + 1];
    if (k === 0xe1 && s.toString('latin1', 4, 8) === 'Exif') {
      const t = s.subarray(10), le = t.toString('latin1', 0, 2) === 'II', u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
      try { const d = le ? t.readUInt32LE(4) : t.readUInt32BE(4); for (let j = 0; j < u16(d); j++) if (u16(d + 2 + j * 12) === 0x112) turn = u16(d + 2 + j * 12 + 8); } catch { /* unreadable: leave it out */ }
    } else if (k !== 0xe1 && k !== 0xed && k !== 0xfe) keep.push(s);
    i += 2 + n;
  }
  if (turn > 1 && turn < 9) keep.splice(1, 0, Buffer.from([0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]));
  return Buffer.concat([...keep, b.subarray(i)]);
}

/* Markdown to the design system's parts. HTML typed into a post never runs: its tags are dropped and its words stay */
function render(md, notes, used) {
  const ids = new Set(), toc = []; let top = 0, last = 1, title = 'Table';
  const figure = (t) => {
    const f = picture(t.href); if (!f) { notes.push(`picture not found in the media folder, left out: ${t.href}`); return ''; }
    if (!t.text) notes.push(`picture without a description for people who cannot see it: ${f}`);
    used.add(f); return `<figure class="rj-media"><img src="${urlOf(f)}" alt="${esc(t.text || '')}" loading="lazy" decoding="async">${t.title ? `<figcaption>${esc(t.title)}</figcaption>` : ''}</figure>`;
  };
  const marked = new Marked({ gfm: true, async: false, renderer: {
    html(t) {
      if (/^<br\s*\/?>\s*$/i.test(t.text)) return '<br>';
      const img = /^\s*<img\s[^>]*>\s*$/i.test(t.text) && ((n) => (t.text.match(new RegExp(`\\s${n}="([^"]*)"`, 'i')) || [])[1]);
      if (img) return figure({ href: img('src'), text: img('alt'), title: img('title') });
      const words = t.text.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[a-z][^>]*>/gi, '');
      if (!/^\s*<(\/?(u|p|div|span)\b|!--)/i.test(t.text)) notes.push('HTML inside the text is left out, only its words are kept');
      return t.block ? (words.trim() ? `<p>${esc(words.trim())}</p>\n` : '') : esc(words);
    },
    heading(t) {
      top ||= t.depth; const level = Math.min(Math.max(2, 2 + t.depth - top), last + 1, 4); last = level;
      const inner = this.parser.parseInline(t.tokens); title = plain(inner); let id = 's-' + (slugOf(title) || 'part'); while (ids.has(id)) id += '-2'; ids.add(id);
      if (level === 2) toc.push([id, title]); return `<h${level} id="${id}">${inner}</h${level}>\n`;
    },
    paragraph(t) {
      const real = t.tokens.filter((x) => !(x.type === 'text' && !x.text.trim()) && x.type !== 'br');
      if (real.length && real.every((x) => x.type === 'image')) return real.map(figure).join('\n') + '\n';
      return `<p>${this.parser.parseInline(t.tokens)}</p>\n`;
    },
    image(t) { const f = picture(t.href); if (!f) { notes.push(`picture not found in the media folder, left out: ${t.href}`); return ''; } used.add(f); return `<img src="${urlOf(f)}" alt="${esc(t.text || '')}" loading="lazy">`; },
    link(t) {
      const inner = this.parser.parseInline(t.tokens), u = String(t.href).replace(/^https:\/\/(www\.)?itsrj\.in(?=\/|$)/, '') || '/';
      if (/^(\/(?!\/)|#|mailto:)/.test(u)) return `<a href="${esc(u)}">${inner}</a>`;
      if (/^https?:\/\//i.test(u)) return `<a href="${esc(u)}" rel="external noopener">${inner}</a>`;
      notes.push(`link left out, only web and e-mail addresses work: ${t.href}`); return inner;
    },
    code(t) { return `<pre class="rj-pre" tabindex="0"><code>${esc(t.text)}</code></pre>\n`; },
    blockquote(t) { return `<blockquote class="rj-quote">${this.parser.parse(t.tokens)}</blockquote>\n`; },
    table(t) {
      const cell = (c) => this.parser.parseInline(c.tokens), end = (i) => (t.align[i] === 'right' ? ' class="rj-end"' : '');
      return `<div class="rj-table-wrap"><table class="rj-table"><caption class="rj-sr">${esc(title)}</caption><thead><tr>${t.header.map((c, i) => `<th scope="col"${end(i)}>${cell(c)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td data-label="${esc(plain(cell(t.header[i])))}"${end(i)}>${cell(c)}</td>` : `<th scope="row">${cell(c)}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>\n`;
    },
  } });
  return { html: marked.parse(md).trim(), toc };
}

/* read every post */
const dir = join(from, 'posts'), posts = [], seen = new Map(); let failed = false;
const found = existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.mdx?$/i.test(f)).sort() : [];
/* no post is read without the list of names to check it against */
const hashes = found.length ? privateNames(join(from, 'private-names.json')) : new Set();
for (const file of found) {
  const hold = [], notes = [], used = new Set(), raw = readFileSync(join(dir, file), 'utf8').replace(/^\ufeff/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(raw); let f = {};
  if (!m) hold.push('the fields above the text are missing'); else try { f = load(m[1], { schema: JSON_SCHEMA }) || {}; } catch (e) { hold.push('the fields above the text cannot be read: ' + String(e.message).split('\n')[0]); }
  const say = (k) => (typeof f[k] === 'string' || typeof f[k] === 'number' ? String(f[k]).trim() : ''), live = f.published === true || hold.length > 0;
  const p = { file, title: say('title'), summary: say('summary'), topic: say('topic'), date: (say('date').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0], slug: slugOf(basename(file).replace(/\.mdx?$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '')) };
  if (m) for (const k of ['title', 'summary']) if (!p[k]) hold.push(`no ${k}`);
  if (m && (!p.date || Number.isNaN(Date.parse(p.date)))) hold.push('no date');
  if (p.date && Date.parse(p.date) > Date.now() + 864e5) notes.push('the date is in the future: the post goes live now all the same');
  if (!p.slug || /^(\d+|topic|media)$/.test(p.slug)) hold.push('the file name cannot be used as an address: rename the file');
  if (live && seen.has(p.slug)) hold.push(`same address as ${seen.get(p.slug)}: rename one of the files`); else if (live) seen.set(p.slug, file);
  const r = render(m ? m[2] : '', notes, used); if (m && !plain(r.html)) hold.push('no text');
  if (say('cover')) { const c = picture(say('cover')); if (c) { p.cover = c; used.add(c); p.coverAlt = say('cover_alt'); } else notes.push('cover picture not found in the media folder, left out'); }
  /* the words as typed and as read: bold inside a name must not hide it */
  const words = [raw, p.title, p.summary, plain(r.html), file.replace(/[/_.-]/g, ' '), ...[...used].map((u) => u.replace(/[/_.-]/g, ' '))].join('\n');
  for (const t of findTerms(words, hashes)) hold.push(`confidential name: "${t}"`); if (PHONE.test(words)) hold.push('looks like a phone number');
  for (const u of used) if (readFileSync(join(mediaDir, u)).length > BIG) notes.push(`picture larger than 1.5 MB, slow on a phone: ${u}`);
  Object.assign(p, { html: r.html, toc: r.toc, used, hold, notes, minutes: Math.max(1, Math.round(plain(r.html).split(' ').length / WORDS)) });
  if (live) { if (hold.length) failed = true; posts.push(p); }
  if (check) { const state = !live ? 'draft' : hold.length ? 'HELD BACK' : 'ok'; console.log(`${state}: ${file}`); for (const h of hold) console.log(`  must change${live ? '' : ' before publishing'}: ${h}`); for (const n of notes) console.log(`  worth fixing: ${n}`); }
}
const ready = posts.filter((p) => !p.hold.length).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
if (check) { console.log(`\n${ready.length} of ${posts.length} published posts can go on the site`); process.exit(failed ? 1 : 0); }
console.log(`blog: ${ready.length} posts on the site, ${posts.length - ready.length} held back${failed ? '. The run in the posts repository says why' : ''}`);
rmSync(join(out, 'blog'), { recursive: true, force: true });

/* the site's own head, bar and closing panel, with Blog in the menu of every page */
const menu = (h) => h.replace('<li><a href="/resume/"', '<li><a href="/blog/">Blog</a></li>$&').replace(/(<nav aria-label="Footer">.*?)(<a href="\/notes\/")/, '$1<a href="/blog/">Blog</a>$2');
const walk = (d) => readdirSync(join(out, d), { withFileTypes: true }).flatMap((e) => (e.name.startsWith('.') || /^(design|tailor|tools|assets|node_modules)$/.test(e.name) ? [] : e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') ? [join(d, e.name)] : []));
for (const f of walk('.')) { const h = readFileSync(join(out, f), 'utf8'); if (h.includes('id="menu"') && !h.includes('href="/blog/"')) writeFileSync(join(out, f), menu(h)); }
const tpl = readFileSync(join(out, 'about/index.html'), 'utf8').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\n?/g, '').replace(/ aria-current="page"/g, '');
const lead = tpl.slice(0, tpl.indexOf('<title>')), mid = tpl.slice(tpl.indexOf('<link rel="preload"'), tpl.indexOf('<main id="main">') + 16), tail = tpl.slice(tpl.indexOf('</main><footer'));
const FEED = '<link rel="alternate" type="application/rss+xml" title="Rishabh Jain, blog" href="/blog/feed.xml">\n';
function page(path, { title, desc, body, ld, image, type = 'website', here = 'true', index = true }) {
  const url = SITE + path, img = image ? SITE + image : `${SITE}/assets/share/site.png`, t = esc(title), d = esc(desc);
  const head = `<title>${t} · Rishabh Jain</title>\n<meta name="description" content="${d}">\n<meta name="author" content="Rishabh Jain">\n<meta name="robots" content="${index ? 'index,follow,max-image-preview:large' : 'noindex,follow'}">\n<meta name="theme-color" content="#F5F3F6">\n<link rel="canonical" href="${url}">\n<link rel="icon" href="/favicon.png">\n<meta property="og:title" content="${t}"><meta property="og:description" content="${d}"><meta property="og:type" content="${type}"><meta property="og:url" content="${url}">\n<meta property="og:image" content="${img}"><meta name="twitter:card" content="summary_large_image">\n${FEED}`;
  mkdirSync(join(out, path), { recursive: true });
  writeFileSync(join(out, path, 'index.html'), lead + head + mid.replace('</head>', `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>\n</head>`).replace('<a href="/blog/">Blog</a></li>', `<a href="/blog/" aria-current="${here}">Blog</a></li>`) + '\n' + body + '\n' + tail);
}
const meta = (p) => [p.topic, `${p.minutes} minute${p.minutes > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
const card = (p, h = 'h2') => `<article class="rj-news">${p.cover ? `<div class="rj-ratio"><img src="${urlOf(p.cover)}" alt="" loading="lazy" decoding="async"></div>` : ''}<p class="rj-small">${esc(meta(p))}</p><${h}><a href="/blog/${p.slug}/">${esc(p.title)}</a></${h}><p>${esc(p.summary)}</p></article>`;
const some3 = (n) => `<div class="rj-grid${n === 1 ? ' is-one' : ''}" style="--cols:${Math.min(3, Math.max(2, n))}">`;
/* the lessons on /notes/, read from that page so there is one copy of the words */
const lessons = [...readFileSync(join(out, 'notes/index.html'), 'utf8').matchAll(/<div role="tabpanel" id="([\w-]+)"[^>]*><article[^>]*>(.*?)<\/article>/gs)].map(([, id, h]) => {
  const get = (re) => plain((h.match(re) || ['', ''])[1]); let words = '';
  for (const s of get(/<\/h2><p>(.*?)<\/p>/s).split(/(?<=[.?!]) /)) { if (words && (words + s).length > 170) break; words += (words ? ' ' : '') + s; }
  return { id, title: get(/<h2>(.*?)<\/h2>/s), from: get(/<p class="rj-label[^"]*">(.*?)<\/p>/s), words };
});
if (lessons.length < 3 || lessons.some((l) => !l.title || !l.words)) throw new Error('the lessons on /notes/ could not be read');
/* where only a few fit: one from each programme first */
const mixed = [...lessons.filter((l, i) => lessons.findIndex((o) => o.from === l.from) === i), ...lessons.filter((l, i) => lessons.findIndex((o) => o.from === l.from) !== i)];
const lesson = (l, h = 'h3') => `<article class="rj-news"><p class="rj-small">${esc(l.from)} · 1 minute</p><${h}><a href="/notes/#${l.id}">${esc(l.title)}</a></${h}><p>${esc(l.words)}</p></article>`;
const author = { '@type': 'Person', '@id': `${SITE}/#person`, name: 'Rishabh Jain', url: SITE + '/' };

/* the lists: everything, and one for each topic, nine to a page */
const topics = [...new Set(ready.map((p) => p.topic).filter(Boolean))].map((name) => ({ name, slug: slugOf(name), n: ready.filter((p) => p.topic === name).length })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)), urls = [];
function list(base, posts, topic) {
  const pages = Math.max(1, Math.ceil(posts.length / PER)), link = (n) => (n === 1 ? base : `${base}${n}/`);
  for (let n = 1; n <= pages; n++) {
    const some = posts.slice((n - 1) * PER, n * PER), title = topic ? topic.name : 'Blog', more = n > 1 ? `, page ${n}` : '';
    const tabs = topics.length > 1 ? `<nav class="rj-subnav" aria-label="Topics"><ul><li><a href="/blog/"${topic ? '' : ' aria-current="page"'}>All</a></li>${topics.map((t) => `<li><a href="/blog/topic/${t.slug}/"${topic?.slug === t.slug ? ' aria-current="page"' : ''}>${esc(t.name)}</a></li>`).join('')}</ul></nav>` : '';
    const steps = pages > 1 ? `<nav class="rj-pages" aria-label="Pages of posts"><ol>${Array.from({ length: pages }, (_, i) => `<li><a href="${link(i + 1)}"${i + 1 === n ? ' aria-current="page"' : ''} aria-label="Page ${i + 1}">${i + 1}</a></li>`).join('')}${n < pages ? `<li><a href="${link(n + 1)}" rel="next">Next</a></li>` : ''}</ol></nav>` : '';
    page(link(n), { title: title + more, desc: topic ? `Posts by Rishabh Jain on ${topic.name}.` : 'AI project manager Rishabh Jain writes on running programmes and putting AI to work inside them.', index: !topic && n === 1, here: topic || n > 1 ? 'true' : 'page',
      ld: { '@context': 'https://schema.org', '@type': 'Blog', name: 'Rishabh Jain, blog', url: SITE + link(n), author, blogPost: some.map((p) => ({ '@type': 'BlogPosting', headline: p.title, url: `${SITE}/blog/${p.slug}/`, datePublished: p.date })) },
      body: `<header class="rj-page-head"><div class="rj-wrap"><h1>${topic ? esc(topic.name) : 'Writing on AI and delivery'}${more}</h1><p class="rj-lead">${topic ? `${topic.n} post${topic.n > 1 ? 's' : ''} on this topic.` : 'What I learn from running programmes and putting AI to work inside them.'}</p></div></header>\n<section class="rj-sec rj-sec--tight"><div class="rj-wrap rj-stack blog-list">${some.length ? `${tabs}${some3(some.length)}${some.map((p) => card(p)).join('\n')}</div>${steps}<p class="rj-small"><a href="/blog/feed.xml">Follow with a feed reader (RSS)</a></p>` : `<h2>Short lessons</h2>${some3(3)}${lessons.map((l) => lesson(l)).join('\n')}</div>`}</div></section>${some.length && !topic && n === 1 ? `\n<section class="rj-sec more"><div class="rj-wrap"><h2>Short lessons</h2>${some3(3)}${mixed.slice(0, 3).map((l) => lesson(l)).join('\n')}</div><p class="go rj-row"><a class="rj-go" href="/notes/">See all the lessons</a></p></div></section>` : ''}` });
    if (!topic && n === 1) urls.push(['/blog/', ready[0]?.date]);
  }
}
list('/blog/', ready); if (topics.length > 1) for (const t of topics) list(`/blog/topic/${t.slug}/`, ready.filter((p) => p.topic === t.name), t);

/* the posts */
const media = new Set();
ready.forEach((p) => {
  p.used.forEach((u) => media.add(u));
  const next = [...ready.filter((o) => o !== p && o.topic === p.topic), ...ready.filter((o) => o !== p && o.topic !== p.topic)].slice(0, 2), long = p.toc.length > 2;
  const toc = long ? `<nav class="rj-toc" aria-label="On this page"><b>On this page</b><ol>${p.toc.map(([id, t]) => `<li><a href="#${id}">${esc(t)}</a></li>`).join('')}</ol></nav>` : '';
  const cover = p.cover ? `<div class="rj-ratio post-cover"><img src="${urlOf(p.cover)}" alt="${esc(p.coverAlt || '')}"></div>` : '';
  page(`/blog/${p.slug}/`, { title: p.title, desc: p.summary, type: 'article', image: p.cover && /\.(jpe?g|png|webp)$/i.test(p.cover) ? urlOf(p.cover) : '',
    ld: { '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: p.summary, datePublished: p.date, author, publisher: author, mainEntityOfPage: `${SITE}/blog/${p.slug}/`, ...(p.topic && { articleSection: p.topic }), image: p.cover ? SITE + urlOf(p.cover) : `${SITE}/assets/share/site.png` },
    body: `<article><header class="rj-page-head"><div class="rj-wrap"><nav class="rj-crumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/blog/">Blog</a></li></ol></nav><h1>${esc(p.title)}</h1><p class="rj-lead">${esc(p.summary)}</p><p class="rj-small post-meta">${esc(meta(p))} · <time datetime="${p.date}">${month(p.date)}</time></p></div></header>\n<div class="rj-wrap">${cover}<div class="post${long ? ' post--toc' : ''}">${toc}<div class="rj-prose">\n${p.html}\n</div></div></div></article>\n${next.length ? `<section class="rj-sec more"><div class="rj-wrap"><h2>Read next</h2><div class="rj-grid${next.length === 1 ? ' is-one' : ''}" style="--cols:2">${next.map((o) => card(o, 'h3')).join('\n')}</div></div></section>` : ''}` });
  urls.push([`/blog/${p.slug}/`, p.date]);
});
for (const f of media) { const to = join(out, 'blog/media', f); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, clean(readFileSync(join(mediaDir, f)))); }

/* feed, sitemap and the text for AI assistants */
const abs = (h) => h.replace(/(href|src)="\//g, `$1="${SITE}/`).replace(/\]\]>/g, ']]&gt;');
writeFileSync(join(out, 'blog/feed.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Rishabh Jain, blog</title><link>${SITE}/blog/</link><atom:link href="${SITE}/blog/feed.xml" rel="self" type="application/rss+xml"/><description>Posts on running programmes and putting AI to work inside them.</description><language>en-gb</language>\n${ready.slice(0, 20).map((p) => `<item><title>${esc(p.title)}</title><link>${SITE}/blog/${p.slug}/</link><guid>${SITE}/blog/${p.slug}/</guid><pubDate>${new Date(p.date + 'T00:00:00Z').toUTCString()}</pubDate>${p.topic ? `<category>${esc(p.topic)}</category>` : ''}<description>${esc(p.summary)}</description><content:encoded><![CDATA[${abs(p.html)}]]></content:encoded></item>`).join('\n')}\n</channel></rss>\n`);
const map = join(out, 'sitemap.xml'), old = readFileSync(map, 'utf8').replace(/ *<url><loc>https:\/\/itsrj\.in\/blog\/.*<\/url>\n/g, '');
writeFileSync(map, old.replace('</urlset>', urls.map(([u, d]) => `  <url><loc>${SITE}${u}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}</url>\n`).join('') + '</urlset>'));
/* the home page: the three newest posts, filled up with lessons while there are fewer */
const home = join(out, 'index.html'), before = readFileSync(home, 'utf8'), MARK = /<!-- blog -->[\s\S]*?<!-- \/blog -->/;
if (!MARK.test(before)) throw new Error('the home page has no place for the blog');
writeFileSync(home, before.replace(MARK, () => `<!-- blog -->\n<section class="rj-sec" id="blog"><div class="rj-wrap"><div class="rj-sec-head"><h2 class="rj-sec-title">From the blog</h2><p class="rj-lead">What I learn from running programmes and putting AI to work inside them.</p></div>${some3(3)}${[...ready.slice(0, 3).map((p) => card(p, 'h3')), ...mixed.map((l) => lesson(l))].slice(0, 3).join('\n')}</div><p class="go rj-row"><a class="rj-go" href="/blog/">Go to the blog</a></p></div></section>\n<!-- /blog -->`));
const txt = join(out, 'llms.txt'), was = readFileSync(txt, 'utf8').replace(/## Blog\n[\s\S]*?(?=## Contact)/, '');
if (ready.length) writeFileSync(txt, was.replace('## Contact', `## Blog\n\n${ready.slice(0, 30).map((p) => `- [${p.title.replace(/[[\]]/g, '')}](${SITE}/blog/${p.slug}/): ${p.summary.replace(/\s+/g, ' ')}`).join('\n')}\n\n## Contact`));
