// node tailor/tests/calib.mjs [--unseen|--fresh] [--show] [id]   How close Tailor comes to a careful reader on ads it was not built from.
import { readFileSync } from 'node:fs';
import { createEngine } from '../js/engine.js';
import { resolveTag } from '../js/taxonomy.js';
import { CALIB as TUNED } from './calib-jds.mjs';
import { UNSEEN } from './unseen-jds.mjs';
import { FRESH } from './fresh-jds.mjs';
const CALIB = process.argv.includes('--fresh') ? FRESH : process.argv.includes('--unseen') ? UNSEEN : TUNED;
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8'), only = process.argv.slice(2).filter((a) => !a.startsWith('--')), show = process.argv.includes('--show');
const engine = createEngine({ skillsTxt: read('data/skills.txt'), profile: JSON.parse(read('data/profile.json')), rules: JSON.parse(read('data/rules.json')) }), today = new Date('2026-12-28');
const n = { band: 0, found: 0, asks: 0, state: 0, lines: 0, want: 0, noise: 0 }; let failures = 0;
for (const J of CALIB.filter((j) => !only.length || only.includes(j.id))) {
  const { jd, match } = engine.analyze(J.text, { today }), resume = engine.compose(jd, match, { today }), sc = engine.score(jd, match, resume, { today }), notes = [];
  const inFit = sc.total >= J.fit[0] && sc.total <= J.fit[1]; n.band += inFit;
  for (const [name, level] of Object.entries(J.asks)) { n.asks++; const id = resolveTag(name, engine.tax, engine.idx), row = match.rows.find((r) => r.id === id); if (!id) { notes.push(`not in the library: ${name}`); continue; } if (!row) { notes.push(`not seen: ${name}`); continue; } n.found++;
    const s = sc.rows.find((r) => r.id === id), got = !s ? (row.status === 'matched' ? 2 : row.status === 'gap' ? 0 : 1) : { proven: 2, shown: 2, listed: 1, related: 1, missing: 0 }[s.state]; if (got === level) n.state++; else notes.push(`${name}: reader ${level}, Tailor ${got}`); }
  const on = new Set(resume.roles.flatMap((r) => r.bullets.map((b) => b.id))); for (const l of J.lines) { n.want++; if (on.has(l)) n.lines++; else notes.push('line left out: ' + l); }
  for (const w of J.never || []) if (match.rows.some((r) => r.name.toLowerCase() === w.toLowerCase())) { n.noise++; notes.push('false skill: ' + w); }
  console.log(`${inFit ? '  ' : '! '}${J.id.padEnd(20)} ${String(sc.total).padStart(3)} ${sc.band.padEnd(8)} reader ${J.fit.join('-').padEnd(6)} ${notes.join(' | ')}`);
  if (show) { console.log('   title', jd.title?.text, '->', resume.headline); console.log('   parts', Object.entries(sc.parts).map(([k, v]) => k + ' ' + (v ? v.value.toFixed(2) + (v.n ? '/' + v.n : '') : '-')).join(', ')); console.log('   rows ', sc.rows.map((r) => `${r.name}${r.must ? '*' : ''} ${r.weight.toFixed(2)} ${r.state}`).join('; ')); console.log('   unknown', jd.unknown.slice(0, 14).map((u) => u.term).join('; ')); console.log('   summary', resume.summary); }
}
const pc = (a, b) => b ? Math.round(100 * a / b) + '%' : '-';
console.log(`\nscore in the reader's range ${n.band}/${only.length || CALIB.length} | asked skills found ${pc(n.found, n.asks)} | judged as the reader does ${pc(n.state, n.asks)} | expected lines chosen ${pc(n.lines, n.want)} | false skills ${n.noise}`);
