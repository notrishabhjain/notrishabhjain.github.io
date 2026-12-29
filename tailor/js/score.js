// Scores the finished resume, not the profile: what is on the page is what an employer's system reads.
// The parts follow what vendors document (see rules.json "_scoring"); the exact formula is ours.

import { tokenize, light, STOP } from './text.js';
import { findSkills, ancestors, descendants } from './taxonomy.js';

const NAMED = new Set(['lang', 'framework', 'engineering', 'cloud', 'devops', 'data', 'ai', 'blockchain', 'security', 'compliance', 'govt', 'domain', 'enterprise', 'tool']);
const idsIn = (text, idx) => new Set(findSkills(tokenize(text || ''), idx, text || '', { ext: false }).map(m => m.id));
const endYear = (end, today) => (!end || end === 'present' ? today.getFullYear() : Number(end.split('-')[0]));

/** Where each skill appears: proven in a bullet (recent or old), or only listed. */
export function locate(resume, tax, idx, today = new Date(), pidx = null) {
  const proven = new Map(); // id -> { bullet, role, age }
  const listed = new Set();
  const put = (id, rec) => { const p = proven.get(id); if (!p || rec.age < p.age) proven.set(id, rec); };
  for (const role of resume.roles) {
    const age = today.getFullYear() - endYear(role.end, today);
    for (const b of role.bullets) {
      for (const id of idsIn(b.text, idx)) {
        put(id, { bullet: b.id, role: role.id, age });
        for (const up of ancestors(tax, id)) put(up, { bullet: b.id, role: role.id, age, via: id });
      }
    }
  }
  const add = (text) => { for (const id of idsIn(text, idx)) { listed.add(id); for (const up of ancestors(tax, id)) listed.add(up); } };
  add(resume.summary); add(resume.headline);
  for (const g of resume.skills) for (const i of g.items) { if (i.id) { listed.add(i.id); for (const up of ancestors(tax, i.id)) listed.add(up); } add(i.label); }
  for (const c of resume.certifications || []) add(c.name);
  for (const e of resume.education || []) add(e.degree);
  // what a line shows without using the word: the profile's own notes say which skills it is evidence of
  const shown = new Map();
  if (pidx) for (const role of resume.roles) {
    const age = today.getFullYear() - endYear(role.end, today);
    for (const b of role.bullets) for (const id of pidx.achievements.get(b.id)?.skills || []) for (const x of [id, ...ancestors(tax, id)]) {
      const p = shown.get(x); if (!p || age < p.age) shown.set(x, { bullet: b.id, role: role.id, age });
    }
  }
  return { proven, listed, shown };
}

const said = new WeakMap();
/** Every word group the profile uses, for "does it know this term at all". */
function profileWords(profile) {
  if (!said.has(profile)) said.set(profile, JSON.stringify([profile.achievements, profile.skills, profile.certifications, profile.education, profile.roles]).toLowerCase().replace(/[^a-z0-9+#.]+/g, ' '));
  return said.get(profile);
}
// Titles for the same work: someone who ran projects has done most of what these jobs are.
const RUNS_DELIVERY = /\b(project|program(?:me)?|delivery|implementation|engagement|portfolio|pmo|transformation|deployment|service delivery)\b.*\b(manager|lead|head|director|owner)\b|\b(manager|lead|head|director)\b.*\b(projects?|programs?|programmes?|delivery|implementation|engagements?|transformation|deployment|advisory|digital|government)\b/i;
const RUNS_PRODUCT = /\bproduct (manager|owner|lead)\b/i;

function titleFit(jd, resume, idx) {
  if (!jd.title) return null;
  const words = (t) => new Set(tokenize(t).filter(x => x.kind === 'w' && !STOP.has(x.t.toLowerCase())).map(x => light(x.t)));
  const want = words(jd.title.text);
  const mine = [resume.headline.split('|')[0], ...resume.roles.map(r => r.title)];
  let best = { score: 0, title: '' };
  for (const t of mine) {
    const have = words(t);
    let s = want.size ? [...want].filter(w => have.has(w)).length / want.size : 0;
    const roles = findSkills(tokenize(t), idx.roles, t, { ext: false }).map(m => m.id);
    if (roles.some(r => jd.titleRoles.includes(r))) s = Math.max(s, 0.85);
    if (RUNS_DELIVERY.test(jd.title.text) && RUNS_DELIVERY.test(t)) s = Math.max(s, 0.7);
    if (RUNS_PRODUCT.test(jd.title.text) && /product|project|program/i.test(t)) s = Math.max(s, RUNS_PRODUCT.test(t) ? 0.8 : 0.5);
    if (s > best.score) best = { score: s, title: t.trim() };
  }
  return best;
}

export function scoreResume({ resume, jd, match, profile, tax, idx, rules, pidx = null, today = new Date() }) {
  const S = rules.scoring;
  const where = locate(resume, tax, idx, today, pidx);
  const rows = new Map();
  for (const r of match.rows) {
    if (r.cat === 'soft' || r.cat === 'role' || r.cat === 'degree' || r.cat === 'cert' || r.weight < 0.06) continue;
    const p = where.proven.get(r.id);
    let credit = 0, state = 'missing';
    if (p) { state = 'proven'; credit = p.age > S.oldYears ? S.provenOld : S.proven; }
    else if (where.shown.has(r.id)) { // in a line by meaning; naming it in the skills list as well makes it plain to a machine
      const age = where.shown.get(r.id).age, named = where.listed.has(r.id);
      state = named ? 'proven' : 'shown'; credit = Math.min(age > S.oldYears ? S.provenOld : S.proven, named ? S.shownListed : S.shown);
    }
    else if (where.listed.has(r.id)) { state = 'listed'; credit = S.listed; }
    else {
      const s = tax.skills.get(r.id);
      // knowing the wider field is not knowing one named law, standard, language or tool in it
      const named = s && NAMED.has(s.cat);
      const near = s ? [...s.related, ...(named ? [] : s.parents.filter(x => !tax.skills.get(x)?.abstract)), ...descendants(tax, r.id)] : [];
      if (near.some(id => where.proven.has(id) || where.shown.has(id))) { state = 'related'; credit = S.related; }
    }
    rows.set(r.id, { id: r.id, name: r.name, weight: r.weight, cat: r.cat, tier: r.tier, must: !!r.must, altOf: r.altOf, credit, state, bullet: p?.bullet || where.shown.get(r.id)?.bullet || null });
  }
  // a list of alternatives is one requirement: every member takes the best member's credit
  for (const g of jd.anyOf || []) {
    const ms = g.ids.map(id => rows.get(id)).filter(Boolean);
    const best = Math.max(0, ...ms.map(r => r.credit));
    for (const r of ms) if (r.altOf) r.credit = Math.max(r.credit, best);
  }
  const list = [...rows.values()];
  const isDomain = (r) => r.cat === 'domain' || r.cat === 'govt';
  const isReq = (r) => (isDomain(r) ? r.must : r.must || r.tier === 'critical'); // a field the ad insists on is a requirement like any other
  const part = (rs) => {
    const w = (r) => r.weight * (r.must && !isDomain(r) && NAMED.has(r.cat) && r.cat !== 'ai' && !r.altOf ? S.namedMust : 1);
    const den = rs.reduce((a, r) => a + w(r), 0);
    return den ? { value: rs.reduce((a, r) => a + w(r) * r.credit, 0) / den, n: rs.length, met: rs.filter(r => r.credit >= S.listed).length } : null;
  };
  // Terms a required line names that neither the library nor the profile knows: they still count against the match.
  const own = ' ' + profileWords(profile) + ' ';
  const strange = (jd.unknown || []).filter(u => /[A-Z]/.test(u.term) && u.spans.some(sp => jd.items.some(it => it.must && it.section !== 'about' && sp.s >= it.s && sp.s < it.e)) && !own.includes(' ' + u.term.toLowerCase() + ' '));
  const title = titleFit(jd, resume, idx);
  const parts = {
    required: part(list.filter(isReq)),
    preferred: part(list.filter(r => !isReq(r) && !isDomain(r))),
    title: title ? { value: title.score, detail: title.title } : null,
    domain: part(list.filter(isDomain))
  };
  if (strange.length) {
    const base = parts.required || { value: 0, n: 0, met: 0 };
    const share = Math.min(S.unknownShare, strange.length / (strange.length + Math.max(3, base.n)));
    parts.required = { ...base, value: base.value * (1 - share), n: base.n + strange.length, unknown: strange.map(u => u.term) };
  }
  let num = 0, den = 0;
  for (const [k, w] of Object.entries(S.parts)) if (parts[k]) { num += w * parts[k].value; den += w; }
  let total = den ? 100 * num / den : 0;
  if (title && title.score < S.titleFloor) total *= S.titleFloor + title.score;
  total = Math.round(total);
  let capped = false;
  if (parts.required && parts.required.value < S.requiredFloor && total >= S.bands[1][0]) { total = S.bands[1][0] - 1; capped = true; }

  const text = `${(resume.education || []).map(e => e.degree).join(' ')}`;
  const certs = (resume.certifications || []).map(c => `${c.name} ${c.issuer || ''}`).join(' ').toLowerCase();
  const checks = [];
  if (match.years.asked) checks.push({ type: 'experience', ok: match.years.ok, text: `${match.years.asked}+ years asked, you have ${match.years.profile}` });
  for (const h of jd.hard || []) {
    let ok = null;
    if (h.type === 'degree') {
      const master = /\b(master|mba|m\.?\s?tech|post[- ]?grad)/i.test(h.text) && !/\bbachelor|b\.?\s?tech|b\.?e\b/i.test(h.text);
      ok = master ? /\b(master|mba|pgdm|post ?graduate|m\.?tech)/i.test(text) : /\b(bachelor|b\.?\s?tech|b\.?e\b)/i.test(text);
    } else if (h.type === 'certification') {
      const named = [...h.text.matchAll(/\b(PMP|PRINCE2|CSM|ITIL|SAFe|PMI-ACP|CSPO|PgMP|Lean Six Sigma)\b/gi)].map(m => m[0].toLowerCase());
      if (!named.length) continue;
      ok = named.some(n => certs.includes(n) || (n === 'csm' && certs.includes('scrum master')));
    }
    checks.push({ type: h.type, ok, text: h.text.length > 130 ? h.text.slice(0, 128) + '…' : h.text });
  }
  // several required skills absent altogether is not a strong match, however good the rest is
  const absent = list.filter(r => isReq(r) && !r.altOf && r.state === 'missing' && r.weight >= 0.25).length + strange.length;
  let held = 0;
  if (absent > S.strongMaxMissing && total >= S.bands[0][0]) { total = S.bands[0][0] - 1; held = absent; }
  // a plain "required" that the profile does not meet costs a little; another profession caps the score
  for (const c of checks) if (c.ok === false) total = Math.round(total * S.failedCheck);
  let field = null;
  if (jd.field && total > jd.field.cap) { total = jd.field.cap; field = jd.field; } else if (jd.field) field = jd.field;
  const band = S.bands.find(([min]) => total >= min)[1];
  const missing = list.filter(r => isReq(r) && !r.altOf && r.state !== 'proven').sort((a, b) => b.weight - a.weight);
  return { total, band, capped, held, field, parts, rows: list, missing, checks };
}
