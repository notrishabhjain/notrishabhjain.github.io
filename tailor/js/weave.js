// Suggests how a missing keyword could sit inside a line already on the resume.
// It never decides that a claim is true: the app shows the edited line and the owner confirms it.

import { tokenize, light, STOP } from './text.js';
import { findSkills } from './taxonomy.js';

const USING = new Set(['method', 'lang', 'framework', 'engineering', 'cloud', 'devops', 'data', 'ai', 'blockchain', 'enterprise', 'tool']);
const PRODUCT = new Set(['lang', 'framework', 'cloud', 'devops', 'enterprise', 'tool', 'data', 'method']);
const FIELD = new Set(['domain', 'govt']);
const NEVER = new Set(['soft', 'cert', 'degree', 'role']);

const wordsOf = (t) => new Set(tokenize(t).filter(x => x.kind === 'w' && !STOP.has(x.t.toLowerCase()) && x.t.length > 2).map(x => light(x.t)));

const STANDARD = /\b(ISO|IEC|Act|GDPR|SOC ?2|NIST|PCI|HIPAA|DPDP|WCAG|GIGW|SOX|Basel|MiFID|FedRAMP|RMF)\b/;
const ACTIVITY = /(migration|planning|analysis|development|integration|testing|reporting|design|evaluation|adoption|forecasting|discovery|mapping|automation|onboarding|budgeting|modell?ing|monitoring|estimation|writing|grooming|prioriti[sz]ation|training|research)$/i;
const PRACTICE = /(management|governance|delivery|leadership|operations|assurance|engineering|strategy|turnaround)$/i;

/** The library's name for the skill, or the JD's spelling of it when the two are interchangeable. */
export function phraseOf(row) {
  if (row.cat === 'unknown') return row.name.trim();
  const same = (row.surfaces || []).filter(x => x.swap && x.surface.length <= 40 && !/\b(manager|managers|lead)\b/i.test(x.surface)).sort((x, y) => y.count - x.count)[0];
  const t = (same ? same.surface : row.name).trim();
  if (/ Act$/.test(t)) return 'the ' + t;
  if (PRODUCT.has(row.cat) && !ACTIVITY.test(t) && !PRACTICE.test(t)) return same && /[A-Z]/.test(t) ? t : row.name;
  // lower-case ordinary words; keep acronyms and names with capitals inside
  return t.split(' ').map(w => (/^[A-Z][a-z]+(-[a-z]+)*$/.test(w) ? w.toLowerCase() : w)).join(' ');
}

function connector(row, phrase, text) {
  if (STANDARD.test(phrase) || row.cat === 'compliance') return ', in line with ';
  if (FIELD.has(row.cat)) return ' in ';
  if (row.cat === 'security') return ', covering ';
  if (PRACTICE.test(phrase)) return ', as part of ';
  const activity = ACTIVITY.test(phrase) || (!USING.has(row.cat) && row.cat !== 'unknown') || row.why === 'cue';
  if (activity) return /\bincluding\b/i.test(text) ? ', with ' : ', including ';
  return /\busing\b/i.test(text) ? ', with ' : ', using ';
}

const depthAt = (t, i) => { let d = 0; for (let k = 0; k < i; k++) { if (t[k] === '(') d++; if (t[k] === ')') d--; } return d; };

/** Places the phrase can go: after the main clause, and at the end of the sentence. */
export function insertAt(text) {
  const spots = [];
  const re = /;\s|,\s(?=(?:so|which|with|by|then|cutting|saving|raising|reducing|holding|making|taking|giving|leaving)\b)|\s(?=by\s+\w+ing\b)/g;
  let m;
  while ((m = re.exec(text))) if (m.index >= 32 && !depthAt(text, m.index)) { spots.push(m.index); break; }
  const semi = text.indexOf('; ');
  const end = semi > 32 && !depthAt(text, semi) ? semi : text.replace(/[.\s]+$/, '').length;
  if (!spots.includes(end)) spots.push(end);
  return spots;
}

function put(text, at, add) {
  const before = text.slice(0, at).replace(/[,\s]+$/, '');
  const rest = text.slice(at);
  // a clause that follows needs its comma back
  const tail = /^[.;,]/.test(rest) ? rest : rest.trim() ? ', ' + rest.trim() : '.';
  return before + add + tail;
}

/**
 * row: a match row, or { name, cat: 'unknown', why } for a term the library does not know.
 * Returns up to rules.weave.options suggestions, best first.
 */
export function weaveOptions({ row, resume, jd, tax, idx, rules, woven = {}, locked = new Set(), topics = new Map() }) {
  if (NEVER.has(row.cat)) return [];
  const W = rules.weave;
  const s = tax.skills.get(row.id);
  const close = new Set([...(s ? [...s.related, ...s.children] : []), ...((W.affinity || {})[row.id] || [])]);
  const kin = new Set(s ? s.parents.flatMap(p => [p, ...(tax.skills.get(p)?.children || [])]) : []);
  kin.delete(row.id);
  const lines = (row.context && row.context.length ? row.context : (row.spans || []).map(sp => (jd.items.find(it => sp.s >= it.s && sp.s < it.e) || {}).text)).filter(Boolean);
  const ctxIds = new Set(lines.flatMap(t => findSkills(tokenize(t), idx, t, { ext: false }).map(m => m.id)));
  ctxIds.delete(row.id);
  const ctxWords = new Set(lines.flatMap(t => [...wordsOf(t)]));
  const phrase = phraseOf(row);
  const technical = USING.has(row.cat) || row.cat === 'unknown' || row.cat === 'security' || row.cat === 'compliance';
  const floor = technical ? W.minFitTechnical : W.minFit;
  const hosts = [];
  const loose = [];
  const makes = /\b(buil[dt]|platform|system|architecture|deploy\w*|engineer\w*|develop\w*|automat\w*|pipeline)\b/i;
  resume.roles.forEach((role, k) => {
    for (const b of role.bullets) {
      if (b.custom || locked.has(b.id) || b.text.toLowerCase().includes(phrase.toLowerCase())) continue;
      const mine = new Set(findSkills(tokenize(b.text), idx, b.text, { ext: false }).map(m => m.id));
      for (const id of topics.get(b.id) || []) mine.add(id); // topics the owner tagged on the achievement
      let fit = 0;
      const why = [];
      for (const id of mine) {
        const n = tax.skills.get(id);
        if (!n || n.abstract) continue;
        if (close.has(id)) { fit += 3; why.push(n.name); }
        else if (kin.has(id)) { fit += 1.5; why.push(n.name); }
        else if (s && n.cat === s.cat) fit += 0.4;
        if (ctxIds.has(id)) { fit += 1.2; why.push(n.name); }
      }
      const shared = [...wordsOf(b.text)].filter(w => ctxWords.has(w)).length;
      fit = Math.min(fit, 7) + Math.min(shared * 0.35, 1.6);
      const strong = fit >= floor;
      if (!strong && technical && makes.test(b.text)) fit += 1;
      fit += [0.6, 0.4, 0.2][k] || 0;
      fit -= 1.8 * (woven[b.id]?.length || 0);
      if (b.manual && !woven[b.id]) fit -= 0.5;
      const add = connector(row, phrase, b.text) + phrase;
      const variants = insertAt(b.text).map(at => put(b.text, at, add)).filter(t => t.length <= W.maxLength);
      if (variants.length) (strong ? hosts : loose).push({ bullet: b.id, role: role.id, company: role.company, before: b.text, variants, fit, why: [...new Set(why)].slice(0, 3) });
    }
  });
  const by = (a, b) => b.fit - a.fit;
  hosts.sort(by);
  // Nothing fits well: offer the closest lines, marked as loose, rather than nothing.
  if (!hosts.length) return loose.sort(by).slice(0, 2).map(({ variants, ...o }) => ({ ...o, after: variants[0], phrase, loose: true }));
  const out = [];
  for (const h of hosts.slice(0, 2)) out.push({ ...h, after: h.variants[0] });
  if (hosts[0] && hosts[0].variants[1]) out.splice(1, 0, { ...hosts[0], after: hosts[0].variants[1] });
  return out.slice(0, W.options).map(({ variants, ...o }) => ({ ...o, phrase }));
}
