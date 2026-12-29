// Tailor browser app. Everything runs here, in the browser. The one thing that sends resume text anywhere is
// the optional AI rewrite (ai.js), which runs only when its button is pressed, through the user's own backend (backend/).

import { createEngine } from './engine.js';
import { buildDocx } from './docx.js';
import { buildPdf } from './pdf.js';
import { atsCheck } from './ats.js';
import { tokenize, escapeHtml as esc, slug } from './text.js';
import { findSkills } from './taxonomy.js';
import { AiError, askAi, backendUrl, buildRequest, changed, checkLink, connectionFrom, review, sourceLines } from './ai.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const store = {
  get(k, d) { try { const v = localStorage.getItem('tailor.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tailor.' + k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem('tailor.' + k); } catch { /* ignore */ } }
};

// Optional extended library: ~31k skill names from the open-source SkillNER project
// (derived from the Lightcast/EMSI Open Skills list). Fetched only when switched on, then cached.
const EXT_URL = 'https://raw.githubusercontent.com/AnasAito/SkillNER/master/buckets/skill_db_relax_20.json';

const CATEGORIES = [
  ['delivery', 'Delivery and governance'], ['product', 'Product and analysis'], ['commercial', 'Commercial'],
  ['leadership', 'Leadership and stakeholders'], ['engineering', 'Technology'], ['tool', 'Tools'],
  ['compliance', 'Compliance and standards'], ['govt', 'Government'], ['domain', 'Industry'], ['cert', 'Certification']
];

const S = {
  data: null, profile: null, userSkills: [], ignored: new Set(), corpus: { n: 0, df: {}, seen: [] },
  extOn: false, ext: null, extStatus: '', engine: null,
  hash: null, jd: null, match: null, resume: null, overrides: {}, ats: null, docx: null,
  filter: 'all', focus: null, editing: null, ai: null
};

// ---------------------------------------------------------------- boot

async function boot() {
  try {
    const [skillsTxt, profile, rules] = await Promise.all([
      fetch('data/skills.txt').then(r => r.text()),
      fetch('data/profile.json').then(r => r.json()),
      fetch('data/rules.json').then(r => r.json())
    ]);
    S.data = { skillsTxt, profile, rules: { ...rules, confidentialHashes: store.get('names', []) } };
  } catch (e) {
    $('#status').textContent = 'Could not load the data files. Serve this folder over http(s), not file://.';
    return;
  }
  S.contact = store.get('contact', {});
  migrateStoredProfile();
  S.profile = currentProfile();
  S.userSkills = store.get('userSkills', []);
  S.ignored = new Set(store.get('ignored', []));
  S.corpus = store.get('corpus', { n: 0, df: {}, seen: [] });
  S.extOn = store.get('ext', false);
  if (S.extOn) await loadExtended(false);
  rebuild();
  wire();
  const last = store.get('lastJD', '');
  if (last) { $('#jdInput').value = last; analyse(false); }
  arriveFromDashboard();
}

// Contact details live apart from the profile, so the bundled profile can be updated without
// losing them, and a phone number never has to go into the public repository.
const CONTACT_KEYS = ['name', 'location', 'email', 'email2', 'phone', 'linkedin', 'website'];

function currentProfile() {
  const base = store.get('profile', null) || S.data.profile;
  const p = { ...S.data.profile, ...base };
  p.person = { ...S.data.profile.person, ...(base.person || {}), ...S.contact };
  if (/^(https?:\/\/)?notrishabhjain\.github\.io\/?$/.test(p.person.website || '')) p.person.website = S.data.profile.person.website; // the site moved
  if (/linkedin\.com\/in\/notrishabhjain\/?$/.test(p.person.linkedin || '')) p.person.linkedin = S.data.profile.person.linkedin; // so did the LinkedIn page
  return p;
}

// A full profile saved by an older version would hide every later improvement to the bundled one.
// Keep its contact details, back it up, and move to the current bundled profile.
function migrateStoredProfile() {
  const stored = store.get('profile', null);
  if (!stored || stored.version === S.data.profile.version) return;
  const person = stored.person || {};
  for (const k of CONTACT_KEYS) {
    if (person[k] && person[k] !== (S.data.profile.person || {})[k] && !S.contact[k]) S.contact[k] = person[k];
  }
  store.set('contact', S.contact);
  store.set('profileBackup', stored);
  store.del('profile');
  setTimeout(() => toast('Updated to the latest profile. Your contact details were kept.'), 600);
}

function saveContact(fields) {
  for (const k of CONTACT_KEYS) {
    if (fields[k] == null) continue;
    const v = String(fields[k]).trim();
    if (v && v !== (S.data.profile.person || {})[k]) S.contact[k] = v; else if (k === 'email2' && !v) S.contact[k] = ''; // left out on purpose
    else delete S.contact[k];
  }
  if (!store.set('contact', S.contact)) toast('Browser storage is unavailable; this lasts until you close the tab.');
  S.profile = currentProfile();
}

function rebuild() {
  try {
    S.engine = createEngine({
      skillsTxt: S.data.skillsTxt, profile: S.profile, rules: S.data.rules,
      userSkills: S.userSkills, extended: S.extOn && S.ext ? S.ext : null
    });
  } catch (e) {
    toast('The profile could not be read: ' + e.message);
    S.profile = S.data.profile;
    S.engine = createEngine({ skillsTxt: S.data.skillsTxt, profile: S.profile, rules: S.data.rules, userSkills: S.userSkills });
  }
  const e = S.engine;
  const bits = [`${e.tax.skills.size} skills`, `${e.pidx.achievements.size} achievements`];
  if (e.extCount) bits.push(`+${e.extCount.toLocaleString()} extended`);
  if (S.corpus.n) bits.push(`${S.corpus.n} JD${S.corpus.n === 1 ? '' : 's'} seen`);
  $('#status').textContent = bits.join(' · ') + ' · runs in your browser';
}

async function loadExtended(fetchIfMissing = true) {
  S.extStatus = 'Loading…';
  try {
    let res = null, cache = null;
    if ('caches' in window) { cache = await caches.open('tailor-ext'); res = await cache.match(EXT_URL); }
    if (!res) {
      if (!fetchIfMissing) { S.extStatus = 'Not downloaded yet'; return false; }
      res = await fetch(EXT_URL, { mode: 'cors' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      if (cache) await cache.put(EXT_URL, res.clone());
    }
    const json = await res.json();
    S.ext = Object.values(json).map(v => ({ name: v.skill_name, type: v.skill_type }));
    S.extStatus = `${S.ext.length.toLocaleString()} names loaded`;
    return true;
  } catch (e) {
    S.ext = null;
    S.extStatus = 'Could not load: ' + e.message;
    return false;
  }
}

// ---------------------------------------------------------------- analysis

function hashOf(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

function analyse(focusResume = true) {
  const text = $('#jdInput').value.trim();
  if (!text) { fieldError($('#jdInput'), 'Paste a job description first.'); return; }
  clearError($('#jdInput'));
  store.set('lastJD', text);
  S.hash = hashOf(text);
  S.overrides = store.get('ov.' + S.hash, {});
  const { jd, match } = S.engine.analyze(text, { corpus: S.corpus, ignored: S.ignored, ext: S.extOn });
  S.jd = jd; S.match = match; S.focus = null; S.gapOpen = null; S.gapPick = {}; S.base = null;
  addToCorpus(S.hash, jd);
  compose();
  refreshFileName();
  showRead(true);
  renderJD();
  renderMatch();
  if (focusResume && matchMedia('(max-width:1100px)').matches) { showPane('matchPane'); $('#tab-matchPane').focus({ preventScroll: true }); }
}

function addToCorpus(hash, jd) {
  const c = S.corpus;
  if (c.seen.includes(hash)) return;
  c.seen.push(hash);
  if (c.seen.length > 400) c.seen.shift();
  c.n++;
  for (const s of jd.skills) if (!s.ext) c.df[s.id] = (c.df[s.id] || 0) + 1;
  store.set('corpus', c);
}

/** The resume with a given set of edits: chosen wordings, a reworded summary, and the user's own additions. */
function draft(overrides) {
  const r = S.engine.compose(S.jd, S.match, { overrides });
  if (overrides._summary) r.summary = overrides._summary.text;
  applyAdditions(r, overrides);
  return r;
}

function compose() {
  S.resume = draft(S.overrides);
  S.score = S.engine.score(S.jd, S.match, S.resume);
  if (!S.base) S.base = S.engine.score(S.jd, S.match, S.engine.compose(S.jd, S.match, {})); // the automatic draft, before any edit
  S.docx = buildDocx(S.resume);
  S.ats = atsCheck(S.resume, S.docx, { idx: S.engine.idx, match: S.match, resumeText: S.engine.resumeText, score: S.score });
  renderResume();
  renderScore();
  for (const id of ['#docxBtn', '#printBtn', '#copyBtn', '#fileName', '#fileStamp', '#aiBtn']) $(id).disabled = false;
  $('#resetBtn').disabled = !Object.keys(S.overrides).length;
}

// Your own additions for this JD: keywords added to Skills and lines you wrote.
// Stored with the per-JD overrides under "_add", so Reset clears them too.
function adds() { return S.overrides._add || (S.overrides._add = { skills: [], lines: [] }); }
function applyAdditions(r, overrides) {
  const a = overrides._add; if (!a) return;
  if (a.skills.length && r.skills.length) {
    const have = new Set(r.skills.flatMap(g => g.items.map(i => i.label.toLowerCase())));
    const extra = a.skills.filter(k => !have.has(k.toLowerCase())).map(k => ({ label: k }));
    if (extra.length) r.skills.push({ label: 'Also', items: extra });
  }
  a.lines.forEach((l, i) => {
    const role = r.roles.find(x => x.id === l.role); if (!role) return;
    role.bullets.push({ id: 'add:' + i, text: l.text, alts: [{ text: l.text }], pinned: true, manual: true, custom: true });
  });
}
function cleanAdds() {
  const a = S.overrides._add;
  if (a && !a.skills.length && !a.lines.length) delete S.overrides._add;
}

// Frames for a new line. The [brackets] have to be filled in before it can be added.
function frames(name) {
  return [`Used ${name} to [what you delivered], [measurable result].`,
    `Introduced ${name} on [programme or product], [result for the client or team].`,
    `Worked with [team or stakeholders] on ${name} for [programme], [outcome].`];
}

// Keywords woven into lines, per bullet: { bulletId: [names] }
const wovenMap = () => Object.fromEntries(Object.entries(S.overrides).filter(([, o]) => o && o.woven).map(([id, o]) => [id, o.woven]));

function weaveIn(id, name, text) {
  const ov = S.overrides[id] || (S.overrides[id] = {});
  if (!ov.woven) ov.prev = { text: ov.text || null, pin: !!ov.pin };
  ov.text = text; ov.pin = true;
  ov.woven = [...(ov.woven || []), name];
}
function unweave(id) {
  const ov = S.overrides[id]; if (!ov || !ov.woven) return;
  if (ov.ai && ov.was?.woven) { undoAi(id); return; }
  const prev = ov.prev || {};
  delete ov.woven; delete ov.prev; delete ov.text; delete ov.pin;
  if (prev.text) ov.text = prev.text;
  if (prev.pin) ov.pin = true;
  if (!Object.keys(ov).length) delete S.overrides[id];
}

function saveOverrides() {
  if (Object.keys(S.overrides).length) store.set('ov.' + S.hash, S.overrides);
  else store.del('ov.' + S.hash);
}

// One click back to an empty start. Edits saved for earlier JDs stay, keyed to that JD.
function clearJD() {
  $('#jdInput').value = '';
  clearError($('#jdInput'));
  store.del('lastJD');
  S.jd = S.match = S.resume = S.docx = S.ats = S.hash = S.score = S.base = null; S.gapOpen = null; S.gapPick = {};
  S.overrides = {}; S.focus = null; S.ai = null;
  showRead(false);
  $('#matchBody').innerHTML = '<p class="rj-empty">Analyse a job description to see which of its skills your profile can back up.</p>';
  $('#resumeBody').innerHTML = '<p class="rj-empty">The tailored resume appears here.</p>';
  for (const id of ['#docxBtn', '#printBtn', '#copyBtn', '#fileName', '#fileStamp', '#resetBtn', '#aiBtn']) $(id).disabled = true;
  $('#fileName').value = '';
  $('#jdInput').focus();
  toast('Cleared');
}

// ---------------------------------------------------------------- JD pane

function showRead(on) {
  $('#jdInput').hidden = on;
  $('#jdRead').hidden = !on;
  $('#editJd').hidden = !on;
}

function statusOf(id) {
  const row = S.match.rows.find(r => r.id === id);
  return row ? row.status : 'gap';
}

function renderJD() {
  const jd = S.jd;
  const meta = [
    ['Title', jd.title ? esc(jd.title.text) : 'not detected'],
    ['Sector', jd.sector === 'public' ? 'Public sector' : 'Private sector'],
    ['Experience asked', jd.years ? `${jd.years}+ yrs (you have ${S.match.years.profile})` : '—'],
    ['Sections', String(jd.sections.length)]
  ];
  $('#jdMeta').innerHTML = meta.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  const spans = [];
  for (const s of jd.skills) {
    const row = S.match.rows.find(r => r.id === s.id);
    const cls = s.cat === 'soft' ? 'soft' : row ? row.status : 'gap';
    for (const m of s.mentions) spans.push({ s: m.s, e: m.e, cls, id: s.id, title: `${s.name} · ${row ? row.status : ''} · weight ${s.score}` });
  }
  for (const u of jd.unknown) for (const sp of u.spans) spans.push({ s: sp.s, e: sp.e, cls: 'unk', id: 'unk:' + u.key, title: 'Not in the skills library: ' + u.term });
  spans.sort((a, b) => a.s - b.s || b.e - a.e);
  let html = '', pos = 0;
  const text = jd.text;
  for (const sp of spans) {
    if (sp.s < pos) continue;
    html += esc(text.slice(pos, sp.s));
    html += `<mark class="${sp.cls}" data-id="${esc(sp.id)}" title="${esc(sp.title)}">${esc(text.slice(sp.s, sp.e))}</mark>`;
    pos = sp.e;
  }
  html += esc(text.slice(pos));
  $('#jdView').innerHTML = html;
}

// ---------------------------------------------------------------- match pane

const TONE = { matched: 'ok', claimed: 'warn', related: 'warn', gap: 'bad' };
const LABEL = { matched: 'Matched', claimed: 'Skills list', related: 'Related', gap: 'Gap' };

function renderMatch() {
  const m = S.match;
  const rows = m.rows.filter(r => r.weight >= 0.06 && r.cat !== 'role');
  const counts = { matched: 0, claimed: 0, related: 0, gap: 0 };
  for (const r of rows) counts[r.status]++;
  const show = rows.filter(r => S.filter === 'all' ? true : S.filter === 'partial' ? (r.status === 'related' || r.status === 'claimed') : r.status === S.filter);
  const ev = (r) => {
    if (!r.evidence.length) return r.via ? `via ${esc(r.via)}` : r.status === 'gap' ? 'No evidence in your profile, so it stays off the resume' : '';
    const a = S.engine.pidx.achievements.get(r.evidence[0]);
    return (r.via ? `via ${esc(r.via)} · ` : '') + esc((a.short || a.text).slice(0, 90));
  };
  const sorted = [...show].sort((a, b) => b.weight - a.weight);
  let h = `<div id="scoreBox"></div>
  <div id="gapBox"></div>
  <details class="rj-fold all"${S.filter !== 'all' || S.focus || $('#matchBody .all')?.open ? ' open' : ''}><summary><h3>Every skill in the job description (${rows.length})</h3></summary><div>
  <ul class="legend rj-hint"><li><span class="rj-status rj-status--ok">Matched</span> an achievement proves it</li><li><span class="rj-status rj-status--warn">Partial</span> related skill or skills list</li><li><span class="rj-status rj-status--bad">Gap</span> never written in</li></ul>
  <div class="rj-seg" role="group" aria-label="Filter skills">
    ${[['all', `All ${rows.length}`], ['matched', `Matched ${counts.matched}`], ['partial', `Partial ${counts.related + counts.claimed}`], ['gap', `Gaps ${counts.gap}`]]
      .map(([k, l]) => `<button type="button" data-filter="${k}" aria-pressed="${S.filter === k}">${l}</button>`).join('')}
  </div>
  <ul class="rj-list rows">`;
  for (const r of sorted.slice(0, 80)) {
    h += `<li class="row${S.focus === r.id ? ' focus' : ''}" data-id="${esc(r.id)}">
      <div class="nm"><button type="button" class="rj-row-btn" aria-pressed="${S.focus === r.id}">${esc(r.name)}</button>${r.tier === 'critical' ? '<span class="tier">critical</span>' : ''}${r.must && r.tier !== 'critical' ? '<span class="tier">must</span>' : ''}</div>
      <span class="w" role="img" aria-label="Weight ${r.score} of 100" title="weight ${r.score}" style="--v:${Math.max(4, r.score)}%"></span>
      <span class="rj-status rj-status--${TONE[r.status]}">${LABEL[r.status]}</span>
        <small>${r.surface && r.surface.toLowerCase() !== r.name.toLowerCase() ? '“' + esc(r.surface) + '” · ' : ''}${ev(r)}</small>
    </li>`;
  }
  if (!sorted.length) h += '<li>Nothing here.</li>';
  h += '</ul></div></details>';

  // unknown terms inbox
  const unk = S.jd.unknown.filter(u => u.w >= 0.5).slice(0, 20);
  h += `<div class="block"><h3>Terms not in the library</h3>
    <p class="rj-hint">Phrases the rules picked out of the JD that the skills library does not know yet. Add them once and every future JD benefits.</p>`;
  if (!unk.length) h += '<p class="rj-hint">None. Every skill-like phrase was recognised.</p>';
  else {
    h += '<ul class="rj-list inbox">';
    for (const u of unk) {
      h += `<li data-key="${esc(u.key)}" data-term="${esc(u.term)}"><b>${esc(u.term)}</b><small>${u.count}× · ${u.why === 'cue' ? 'after “experience with…”' : u.why === 'shape' ? 'technical shape' : 'proper noun'}</small>
        <select aria-label="Category for ${esc(u.term)}" class="rj-input cat">${CATEGORIES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
        <button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="add" aria-label="Add ${esc(u.term)}">Add</button><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="alias" aria-expanded="false" aria-label="Alias of… (${esc(u.term)})">Alias of…</button><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="ignore" aria-label="Ignore ${esc(u.term)}">Ignore</button>
        <div class="alias"><input class="rj-input" list="skillNames" aria-label="Existing skill that ${esc(u.term)} means" placeholder="Existing skill this means"><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="aliasSave">Save</button></div></li>`;
    }
    h += '</ul>';
  }
  h += '</div>';
  if (!$('#skillNames')) {
    const dl = document.createElement('datalist');
    dl.id = 'skillNames';
    document.body.appendChild(dl);
  }
  $('#skillNames').innerHTML = [...S.engine.tax.skills.values()].filter(s => !s.abstract).map(s => `<option value="${esc(s.name)}">`).join('');
  keepFocus($('#matchBody'), () => { $('#matchBody').innerHTML = h; });
  renderScore();
}

const PART = { required: 'Required skills', preferred: 'The work and extras', title: 'Job title', domain: 'Industry' };

/** Score, hard requirements and gaps: redrawn after every change to the resume. */
function renderScore() {
  const box = $('#scoreBox'); if (!box || !S.score) return;
  const sc = S.score, gain = sc.total - S.base.total;
  const bar = (k) => { const p = sc.parts[k]; if (!p) return ''; const v = Math.round(100 * p.value);
    return `<li class="rj-meter" style="--v:${v}%"><span>${PART[k]}</span><i></i><b>${v}%</b></li>`; };
  box.innerHTML = `<div class="rj-card score ${sc.band.toLowerCase()}"><div class="sc-n"><h3>${sc.band} match</h3><span>${sc.total} of 100${gain ? `, ${gain > 0 ? 'up' : 'down'} ${Math.abs(gain)} from your edits` : ''}</span></div>
    <ul class="parts">${Object.keys(PART).map(bar).join('')}</ul>
    ${sc.field ? `<p class="rj-hint"><b>This looks like a job in ${esc(sc.field.name)}.</b> Shared words such as budget or stakeholders do not make it the same work, so the score stays at ${sc.field.cap} or below.</p>` : ''}
    ${sc.parts.required?.unknown ? `<p class="rj-hint">Also asked for, and not known here: ${sc.parts.required.unknown.slice(0, 6).map(esc).join(', ')}. They count against the match.</p>` : ''}
    ${sc.held ? `<p class="rj-hint">Held below Strong because ${sc.held} required skills are not on the resume at all.</p>` : ''}
    ${sc.capped ? '<p class="rj-hint">Held below Good because fewer than half the required skills are on the resume.</p>' : ''}
    <p class="rj-hint">This reads the tailored resume, not your whole profile. A skill a line shows counts more than one that is only listed, recent work counts more than old, and repeating a word adds nothing. It is a guide: no employer's system publishes its formula.</p></div>
    ${sc.checks.length ? `<div class="block"><h3>Check before you apply</h3><p class="rj-hint">Screening questions can rule you out on these, whatever the score.</p><ul class="rj-list hard">${sc.checks.map(c =>
      `<li><span>${esc(c.text)}</span><span class="rj-status rj-status--${c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'warn'}">${c.ok === true ? 'You have it' : c.ok === false ? 'Not on your profile' : 'Your call'}</span></li>`).join('')}</ul></div>` : ''}`;
  renderGaps();
}

/** Critical and required skills the resume does not show in a line, each with a way to work it in. */
function gapList() {
  const no = new Set(S.overrides._no || []);
  const rows = S.score.missing.map(m => ({ ...S.match.rows.find(r => r.id === m.id), state: m.state }));
  const unk = S.jd.unknown.filter(u => u.w >= 1.4 && u.spans.some(sp => { const it = S.jd.items.find(i => sp.s >= i.s && sp.s < i.e); return it && it.must; }))
    .map(u => ({ id: 'unk:' + u.key, name: u.term, cat: 'unknown', why: u.why, spans: u.spans, state: 'missing' }));
  const text = S.engine.resumeText(S.resume).toLowerCase();
  return [...rows, ...unk.filter(u => !text.includes(u.name.toLowerCase()))].filter(r => !no.has(r.name));
}

function diffHtml(before, after, phrase) {
  let i = 0; while (i < before.length && before[i] === after[i]) i++;
  let a = before.length, b = after.length; while (a > i && b > i && before[a - 1] === after[b - 1]) { a--; b--; }
  return esc(after.slice(0, i)) + '<ins>' + esc(after.slice(i, b)) + '</ins>' + esc(after.slice(b));
}

function renderGaps() {
  const box = $('#gapBox'); if (!box) return;
  const list = gapList();
  const open = S.gapOpen;
  const STATE = { missing: 'Not on the resume', shown: 'Shown in a line, but not in the ad\'s words', listed: 'Listed, not shown in a line', related: 'Only something related is shown' };
  const roles = S.resume.roles.map(x => `<option value="${esc(x.id)}">${esc(x.company)}</option>`).join('');
  let h = `<div class="block gaps"><h3>${list.length ? `Critical skills to work in (${list.length})` : 'Critical skills'}</h3>`;
  if (!list.length) h += '<p class="rj-hint">Every required skill is shown in a line on the resume.</p>';
  else h += '<p class="rj-hint">Each suggestion adds the skill to a line you already have. Only accept it if that work really involved the skill. You can edit the wording first.</p><ul class="rj-folds gap-l">';
  S.gapOpts = {};
  // skills that fit an existing line well come first
  const ready = list.slice(0, 14).map(r => ({ r, opts: S.engine.weave(r, S.jd, S.resume, wovenMap()) }));
  const rank = (x) => (!x.opts.length ? 2 : x.opts[0].loose ? 1 : 0);
  ready.sort((a, b) => rank(a) - rank(b));
  ready.forEach(({ r, opts }, k) => {
    S.gapOpts[r.id] = opts;
    const isOpen = open ? open === r.id : k === 0;
    const pick = Math.min(S.gapPick?.[r.id] || 0, Math.max(0, opts.length - 1));
    const o = opts[pick];
    h += `<li data-gid="${esc(r.id)}" data-name="${esc(r.name)}"><details class="rj-fold" name="gap"${isOpen ? ' open' : ''}>
      <summary data-g="toggle"><div><h4>${esc(r.name)}</h4><small>${STATE[r.state]}</small></div></summary>
      <div class="gap-b" id="gap-${k}">`;
    if (o) h += `<p class="rj-hint">${o.loose ? 'No line is a close match. This is the nearest one' : 'Best fit'}: your ${esc(o.company)} line${o.why.length && !o.loose ? `, because it already covers ${esc(o.why.join(', '))}` : ''}.</p>
        <p class="gap-d" data-g="edit" title="Click to edit" tabindex="0" role="button" aria-label="Edit this wording">${diffHtml(o.before, o.after)}</p>
        <textarea class="rj-input" rows="4" aria-label="Edited line" hidden>${esc(o.after)}</textarea>
        <div class="rj-row gap-a"><button type="button" class="rj-btn rj-btn--primary rj-btn--small" data-g="weave">Yes, this is true. Update the line</button>${opts.length > 1 ? `<button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-g="next">Another place (${pick + 1} of ${opts.length})</button>` : ''}</div>`;
    h += `<div class="rj-row gap-m"><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-g="new" aria-expanded="false">Write a new line</button>${r.state === 'listed' ? '' : '<button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-g="skill">Only list it in Skills</button>'}<button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-g="no">I don't have this</button></div>
        <div class="kwline"><select class="rj-input sug" aria-label="Start from">${frames(r.name).map(t => `<option>${esc(t)}</option>`).join('')}</select>
        <textarea rows="3" class="rj-input new" aria-label="New line">${esc(frames(r.name)[0])}</textarea>
        <div class="kwrow"><select class="rj-input role" aria-label="Role">${roles}</select><button type="button" class="rj-btn rj-btn--primary rj-btn--small" data-g="line">Add to resume</button></div></div></div></details></li>`;
  });
  if (list.length) h += '</ul>';
  const no = S.overrides._no || [];
  if (no.length) h += `<p class="rj-hint">Set aside: ${no.map(esc).join(', ')}. <button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-g="undo-no">Bring back</button></p>`;
  keepFocus(box, () => { box.innerHTML = h + '</div>'; });
}

function gapAction(btn) {
  const act = btn.dataset.g, li = btn.closest('li[data-gid]');
  if (act === 'undo-no') { delete S.overrides._no; saveOverrides(); compose(); return; }
  const id = li.dataset.gid, name = li.dataset.name;
  if (act === 'toggle') { S.gapOpen = btn.closest('details').open ? '-' : id; return; } // the browser opens it and closes the others
  const opts = S.gapOpts[id] || [], pick = Math.min(S.gapPick?.[id] || 0, opts.length - 1), o = opts[pick];
  if (act === 'edit') { const t = $('.gap-b>textarea', li); t.hidden = false; $('.gap-d', li).hidden = true; t.focus(); return; }
  if (act === 'next') { S.gapPick = { ...(S.gapPick || {}), [id]: (pick + 1) % opts.length }; S.gapOpen = id; renderGaps(); return; }
  if (act === 'new') { btn.setAttribute('aria-expanded', String(li.classList.toggle('writing'))); if (li.classList.contains('writing')) $('textarea.new', li).focus(); return; }
  if (act === 'weave') {
    const t = $('.gap-b>textarea', li).value.replace(/\s+/g, ' ').trim();
    if (!t) { gapAction($('.gap-d', li)); fieldError($('.gap-b>textarea', li), 'The line is empty.'); return; }
    weaveIn(o.bullet, name, t); toast(`${name} added to your ${o.company} line`);
    S.lastWoven = o.bullet;
  } else if (act === 'skill') { adds().skills.push(name); toast(`${name} listed in Skills`); }
  else if (act === 'no') { S.overrides._no = [...(S.overrides._no || []), name]; }
  else if (act === 'line') {
    const t = $('textarea.new', li).value.replace(/\s+/g, ' ').trim();
    if (!t) { fieldError($('textarea.new', li), 'Write the line first.'); return; }
    if (/\[[^\]]*\]/.test(t)) { fieldError($('textarea.new', li), 'Replace the [bracketed] parts with what you did.'); return; }
    adds().lines.push({ role: $('select.role', li).value, text: /[.!?]$/.test(t) ? t : t + '.' }); toast('Line added to the resume');
  }
  if (S.overrides._no && !S.overrides._no.length) delete S.overrides._no;
  S.gapOpen = null;
  saveOverrides(); compose();
  if (act === 'weave') { const el = $(`#resumeBody li.b[data-id="${CSS.escape(o.bullet)}"]`); if (el) { el.classList.add('fresh'); if (matchMedia('(min-width:1101px)').matches) el.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' }); } }
}

function focusSkill(id) {
  S.focus = S.focus === id ? null : id;
  applyFocus(true);
}

function applyFocus(scroll) {
  $$('#jdView mark').forEach(m => m.classList.toggle('focus', m.dataset.id === S.focus));
  $$('#matchBody .row').forEach(r => { const on = r.dataset.id === S.focus; r.classList.toggle('focus', on); $('.rj-row-btn', r).setAttribute('aria-pressed', String(on)); });
  const row = S.match.rows.find(r => r.id === S.focus);
  const ev = new Set(row ? row.evidence : []);
  $$('#resumeBody li.b').forEach(li => li.classList.toggle('ev', ev.has(li.dataset.id)));
  const first = scroll && $(`#jdView mark[data-id="${CSS.escape(S.focus || '')}"]`);
  if (first) first.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
}

// ---------------------------------------------------------------- resume pane

function markKeywords(text) {
  const jdIds = new Set(S.match.rows.filter(r => r.status !== 'gap' && r.cat !== 'soft').map(r => r.id));
  const ms = findSkills(tokenize(text), S.engine.idx, text, { ext: false }).filter(m => jdIds.has(m.id));
  let out = '', pos = 0;
  for (const m of ms) {
    out += esc(text.slice(pos, m.s)) + `<span class="kw" title="${esc(S.engine.tax.skills.get(m.id)?.name || '')}">${esc(text.slice(m.s, m.e))}</span>`;
    pos = m.e;
  }
  return out + esc(text.slice(pos));
}

const ICON = {
  prev: '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M7.5 2.5L4 6l3.5 3.5"/></svg>',
  next: '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>',
  pin: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M5 1.8h4l-.6 3.6 2.3 2.2H3.3l2.3-2.2zM7 7.6v4.8"/></svg>',
  edit: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2.5 11.5l.6-2.6 6.6-6.6 2 2-6.6 6.6zM8.5 3.5l2 2"/></svg>',
  del: '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>'
};

function renderResume() {
  const r = S.resume, p = r.person;
  let h = p.phone ? '' : `<form class="rj-card phone-ask"><div class="rj-field"><label for="phoneAsk">Add your mobile number</label>
    <p class="rj-hint" id="phoneAskHint">It goes on every resume you download. It is kept in this browser only, never in the public repository.</p>
    <div class="rj-row"><input class="rj-input" id="phoneAsk" type="tel" inputmode="tel" autocomplete="tel" placeholder="+91 98xxx xxxxx" aria-describedby="phoneAskHint" required><button class="rj-btn rj-btn--primary rj-btn--small">Add</button></div></div></form>`;
  h += `<article class="doc" aria-label="Resume preview">
    <h3>${esc(p.name)}</h3><p class="headline">${esc(r.headline)}</p>
    <p class="contact">${[p.location, p.email, p.email2, p.phone, p.linkedin, p.website].filter(Boolean).map(esc).join(' | ')}</p>
    <h4>Summary</h4><p>${markKeywords(r.summary)}${S.overrides._summary ? '<span class="note">reworded with AI</span> <button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="unsummary">Undo</button>' : ''}</p>
    <h4>Skills</h4><div class="skills">${r.skills.map(g => `<p><b>${esc(g.label)}:</b> ${g.items.map(i => esc(i.label)).join(', ')}</p>`).join('')}</div>
    <h4>Work Experience</h4>`;
  for (const role of r.roles) {
    if (!role.bullets.length && !role.unused.length) continue;
    h += `<section class="role" data-role="${esc(role.id)}"><h5>${esc(role.title)}</h5>
      <div class="meta">${esc([role.company, role.location, role.dates].join(' | '))}${role.client ? ` | <i>Client: ${esc(role.client)}</i>` : ''}</div><ul>`;
    for (const b of role.bullets) {
      const idx = b.alts.findIndex(a => a.text === b.text);
      const n = b.alts.length;
      const notes = [b.verify ? `<span class="note is-open" title="${esc(b.note || 'From an older resume; not confirmed yet.')}">unconfirmed</span>` : '', S.overrides[b.id]?.woven ? `<span class="note">added: ${esc(S.overrides[b.id].woven.join(', '))}</span>` : '', S.overrides[b.id]?.ai ? '<span class="note">reworded with AI</span>' : b.manual && !S.overrides[b.id]?.woven ? '<span class="note">edited</span>' : ''].join('');
      if (b.custom) { h += `<li class="b custom" data-id="${esc(b.id)}"><span class="txt">${markKeywords(b.text)}</span><span class="note">your line</span>
        <span class="ctl"><button type="button" class="rj-icon-btn" data-act="unadd" aria-label="Remove this line">${ICON.del}</button></span></li>`; continue; }
      h += `<li class="b${b.pinned ? ' pinned' : ''}" data-id="${esc(b.id)}"><span class="txt">${markKeywords(b.text)}</span>${notes}
        <span class="ctl">
          ${n > 1 && !b.manual ? `<button type="button" class="rj-icon-btn" data-act="prev" aria-label="Previous wording">${ICON.prev}</button><span class="count">${idx >= 0 ? idx + 1 : '–'}/${n}</span><button type="button" class="rj-icon-btn" data-act="next" aria-label="Next wording">${ICON.next}</button>` : ''}
          ${aiOnTop(S.overrides[b.id]) ? '<button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="unai">Undo</button>' : S.overrides[b.id]?.woven ? '<button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-act="unweave">Undo</button>' : ''}
          <button type="button" class="rj-icon-btn" data-act="pin" aria-pressed="${b.pinned}" aria-label="Keep this line">${ICON.pin}</button>
          <button type="button" class="rj-icon-btn" data-act="edit" aria-label="Edit by hand">${ICON.edit}</button>
          <button type="button" class="rj-icon-btn" data-act="remove" aria-label="Remove this line">${ICON.del}</button>
        </span></li>`;
    }
    h += '</ul>';
    if (role.unused.length) {
      h += `<div class="addline"><select class="rj-input" aria-label="Add a line from this role"><option value="">+ Add a line from ${esc(role.company)}…</option>${role.unused.map(id => {
        const a = S.engine.pidx.achievements.get(id);
        const t = a.text.replace(/\{\{([^|}]+)[^}]*\}\}/g, '$1');
        return `<option value="${esc(id)}">${esc(t.length > 90 ? t.slice(0, 88) + '…' : t)}</option>`;
      }).join('')}</select></div>`;
    }
    h += '</section>';
  }
  h += `<h4>Education</h4>${r.education.map(e => `<p><b>${esc(e.degree)}</b>, ${esc(e.school)}, ${esc(e.year)}</p>`).join('')}
    <h4>Certifications</h4>${r.certifications.map(c => `<p>${esc(c.name)}, <span class="meta">${esc(c.issuer)}</span></p>`).join('')}
  </article>`;

  // checks
  const ats = S.ats;
  const say = (tone, word) => `<span class="rj-status${tone ? ' rj-status--' + tone : ''}">${word}</span>`;
  const PASS = say('ok', 'Passed'), LOOK = say('warn', 'Look at'), NOTE = say('', 'Note');
  const mark = (c) => c.ok ? PASS : /Required|Length|Phone/.test(c.label) ? LOOK : say('bad', 'Failed');
  h += `<section class="rj-card checks"><h3>ATS self-check <span class="rj-hint">read back from the .docx</span></h3><ul class="rj-list">
    ${ats.checks.map(c => `<li><div>${esc(c.label)}<small>${esc(c.detail)}</small></div>${mark(c)}</li>`).join('')}</ul></section>`;
  const lint = r.lint.filter(l => l.level === 'warn');
  const info = r.lint.filter(l => l.level === 'info' && /^From the resume PDF/.test(l.msg));
  const aiCount = r.roles.flatMap(x => x.bullets).filter(b => S.overrides[b.id]?.ai).length + (S.overrides._summary ? 1 : 0);
  const handCount = r.roles.flatMap(x => x.bullets).filter(b => b.manual && !S.overrides[b.id]?.ai).length;
  h += `<section class="rj-card checks"><h3>Writing checks</h3><ul class="rj-list">
    ${lint.length ? lint.map(l => `<li><div>${esc(l.msg)}${l.where ? `<small>${esc(l.where)}…</small>` : ''}</div>${LOOK}</li>`).join('') : `<li><div>No filler words, repeated openers or keyword stuffing.</div>${PASS}</li>`}
    ${info.length ? `<li><div>${info.length} line${info.length > 1 ? 's' : ''} marked “unconfirmed” come from an older resume and have not been confirmed yet.<small>Confirm or correct them in your profile.</small></div>${NOTE}</li>` : ''}
    ${S.data.rules.confidentialHashes.length ? '' : `<li><div>The check for private names is off in this browser<small>Load your private list under Library to turn it on.</small></div>${NOTE}</li>`}
    ${aiCount ? `<li><div>${aiCount === 1 ? 'One piece was' : aiCount + ' pieces were'} reworded with AI and accepted by you<small>Each passed the checks for new figures, names, skills and bigger claims. Read them once more before you send.</small></div>${NOTE}</li>` : ''}
    ${handCount ? `<li><div>${handCount} line${handCount > 1 ? 's' : ''} edited or added by you<small>The wording check does not apply to these.</small></div>${NOTE}</li>` : ''}
    <li><div>${aiCount || handCount ? 'Every other sentence' : 'Every sentence'} was assembled from your own wording<small>The app rejects any candidate that uses a word not in that achievement's source text or an approved swap.</small></div>${PASS}</li>
  </ul></section>`;
  keepFocus($('#resumeBody'), () => { $('#resumeBody').innerHTML = h; });
}

function bulletAction(li, act) {
  const id = li.dataset.id;
  if (act === 'unai') { undoAi(id); saveOverrides(); compose(); toast('Line restored'); return; }
  if (act === 'unweave') { unweave(id); saveOverrides(); compose(); toast('Line restored'); return; }
  if (act === 'unadd') { adds().lines.splice(+id.slice(4), 1); cleanAdds(); saveOverrides(); compose(); return; }
  const b = S.resume.roles.flatMap(r => r.bullets).find(x => x.id === id);
  const ov = S.overrides[id] || (S.overrides[id] = {});
  if (act === 'prev' || act === 'next') {
    const i = b.alts.findIndex(a => a.text === b.text);
    const j = (i + (act === 'next' ? 1 : -1) + b.alts.length) % b.alts.length;
    ov.pick = b.alts[j].text;
  } else if (act === 'pin') {
    ov.pin = !ov.pin;
  } else if (act === 'remove') {
    delete ov.pin; ov.exclude = true;
  } else if (act === 'edit') {
    const t = $('.txt', li);
    t.textContent = b.text;
    t.contentEditable = 'true';
    t.setAttribute('role', 'textbox'); t.setAttribute('aria-label', 'Edit this line. Enter saves, Escape cancels.');
    t.focus();
    document.getSelection().selectAllChildren(t);
    $('.ctl', li).classList.add('on');
    t.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); t.blur(); } if (e.key === 'Escape') { t.textContent = b.text; t.blur(); } });
    t.addEventListener('blur', () => {
      const v = t.textContent.replace(/\s+/g, ' ').trim();
      if (v && v !== b.text) { ov.text = v; ov.pin = true; delete ov.ai; delete ov.was; } else if (!v) { delete ov.text; }
      if (!Object.keys(ov).length) delete S.overrides[id];
      saveOverrides(); compose();
    }, { once: true });
    return;
  }
  for (const k of Object.keys(ov)) if (ov[k] == null || ov[k] === false) delete ov[k];
  if (!Object.keys(ov).length) delete S.overrides[id];
  saveOverrides();
  compose();
  if (S.focus) applyFocus(false);
}

// ---------------------------------------------------------------- AI rewrite (optional, through the user's own backend)

const aiOnTop = (ov) => !!ov?.ai && (ov.woven || []).length === (ov.was?.woven || []).length;
function undoAi(id) {
  const was = S.overrides[id]?.was;
  if (was) S.overrides[id] = was; else delete S.overrides[id];
}
function withAi(overrides, items) {
  const o = { ...overrides };
  for (const g of items) {
    if (g.id === 'summary') o._summary = { text: g.after };
    else { const { ai, was, ...rest } = o[g.id] || {}; o[g.id] = { ...rest, text: g.after, pin: true, ai: true, ...(was || o[g.id] ? { was: ai ? was : o[g.id] } : {}) }; }
  }
  return o;
}
const scoreOf = (overrides) => S.engine.score(S.jd, S.match, draft(overrides)).total;

/** Which part of the dialog shows: the key form, the wait, a message or the review. */
function aiShow(view) {
  $('#aiForm').hidden = view !== 'key'; $('#aiLink').hidden = view !== 'link'; $('#aiDash').hidden = true; $('#aiWait').hidden = view !== 'wait'; $('#aiSay').hidden = view !== 'say'; $('#aiReview').hidden = view !== 'review';
  $$('#aiDlg footer [data-for]').forEach(b => { b.hidden = !b.dataset.for.split(' ').includes(view); });
}

function openAi() {
  const d = $('#aiDlg');
  if (!d.open) d.showModal();
  // an answer already paid for and not used yet is shown again instead of asking twice
  const now = new Map([['summary', S.resume.summary], ...S.resume.roles.flatMap(r => r.bullets.map(b => [b.id, b.text]))]);
  if (S.ai?.hash === S.hash) { S.ai.good = S.ai.good.filter(g => now.get(g.id) === g.before); if (S.ai.good.length) { aiReview(); return; } }
  if (!store.get('ai', {}).token) { aiConnect(); return; }
  aiRun();
}

/** Not connected yet: the dashboard does it, and sends the browser back here. */
function aiConnect(why = '') {
  const known = store.get('ai', {}).url || '';
  $('#aiUrl').value = known.replace(/^https:\/\//, '');
  $('#aiFirst').open = !known;
  aiShow('key');
  if (why) fieldError($('#aiUrl'), why); else $('#aiUrl').focus();
}

function goToDashboard() {
  const typed = $('#aiUrl').value.trim();
  if (typed.includes('#connect=')) { arriveFromDashboard(typed.slice(typed.indexOf('#'))); return; } // a link copied in the dashboard
  const url = backendUrl(typed);
  if (!url) { fieldError($('#aiUrl'), 'That is not a web address. It looks like tailor-ai.yourname.workers.dev.'); return; }
  store.set('ai', { url });
  location.href = url;
}

/** Back from the dashboard with a token. The user confirms the address first, because everything sent goes there. */
function arriveFromDashboard(from) {
  const hash = typeof from === 'string' ? from : location.hash;
  if (!hash.startsWith('#connect=')) return;
  const link = connectionFrom(hash);
  history.replaceState(null, '', location.pathname + location.search);
  if (!link) { toast('That connection link is not complete. Press Connect in your dashboard again.'); return; }
  if (!$('#aiDlg').open) $('#aiDlg').showModal();
  S.aiLink = link;
  $('#aiHost').textContent = new URL(link.url).host;
  aiShow('link');
  $('#aiDlg [data-ai=link]').focus();
}

async function aiLink() {
  const link = S.aiLink, b = $('#aiDlg [data-ai=link]');
  if (!link || b.getAttribute('aria-busy') === 'true') return;
  b.setAttribute('aria-busy', 'true');
  try {
    const s = await checkLink(link);
    if (!store.set('ai', link)) throw new AiError('This browser does not allow saving, so it cannot stay connected.');
    $('#aiDlg').close();
    toast(s.ready ? 'Connected. Rewrite with AI is ready.' : 'Connected. Add your NVIDIA key in the dashboard next.');
    if (S.resume && matchMedia('(max-width:1100px)').matches) showPane('resumePane');
  } catch (e) { aiSay('Not connected', e.message, 'warn'); $('#aiDlg [data-ai=again]').hidden = true; $('#aiDash').href = link.url; $('#aiDash').hidden = false; }
  finally { b.removeAttribute('aria-busy'); }
}

function aiSay(title, text, kind = '') {
  $('#aiSay').innerHTML = `<div class="rj-callout${kind ? ' rj-callout--' + kind : ''}"><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;
  aiShow('say');
}

async function aiRun() {
  const link = store.get('ai', {}), hash = S.hash;
  const lines = sourceLines({ resume: S.resume, match: S.match, engine: S.engine });
  $('#aiWaitText').textContent = `Reading the job description, your summary and ${lines.length - 1} lines.`;
  aiShow('wait');
  $('#aiDlg [data-ai=stop]').focus();
  const stop = S.aiStop = new AbortController();
  try {
    let n = 0;
    const answer = await askAi(link, buildRequest({ jdText: S.jd.text, lines, person: S.profile.person }), { signal: stop.signal, tell: (t) => {
      const k = (t.match(/"text"/g) || []).length;
      if (k > n) { n = k; $('#aiWaitText').textContent = `${k} line${k > 1 ? 's' : ''} written so far.`; }
    } });
    if (S.hash !== hash) return;
    const { good, bad } = review(answer, lines, S.engine);
    const base = scoreOf(S.overrides);
    for (const g of good) { g.drop = Math.max(0, base - scoreOf(withAi(S.overrides, [g]))); g.on = !g.drop; }
    S.ai = { hash, good, bad };
    aiReview();
  } catch (e) {
    if (e.kind === 'cancelled') { if ($('#aiDlg').open) $('#aiDlg').close(); return; }
    if (e.kind === 'device') { store.set('ai', { url: link.url }); aiConnect(e.message); return; }
    aiSay('Nothing was changed', e instanceof AiError ? e.message : 'Something went wrong in Tailor: ' + e.message, 'warn');
    $('#aiDash').hidden = !['key', 'model', 'setup', 'limit', 'busy'].includes(e.kind); $('#aiDash').href = link.url;
    $('#aiDlg [data-ai=again]').focus();
  } finally { if (S.aiStop === stop) S.aiStop = null; }
}

function aiReview() {
  const { good, bad } = S.ai;
  const where = new Map(S.resume.roles.flatMap(r => r.bullets.map(b => [b.id, r.company])));
  const refused = bad.length ? `<details class="rj-fold"><summary><h3>Turned down by the checks (${bad.length})</h3></summary><div><ul class="rj-list ai-bad">${bad.map(b => `<li><div>${esc(b.after)}<small>${esc(b.why[0].charAt(0).toUpperCase() + b.why[0].slice(1))}.</small></div></li>`).join('')}</ul></div></details>` : '';
  if (!good.length) {
    aiSay(bad.length ? 'Nothing safe to use' : 'Your wording already fits', (bad.length ? 'Every suggestion said more than your profile does, so Tailor turned them down.' : 'The AI found no line worth changing for this job.'));
    $('#aiSay').insertAdjacentHTML('beforeend', refused);
    $('#aiDlg [data-ai=close]').focus();
    return;
  }
  $('#aiReview').innerHTML = `<p class="ai-gain" id="aiGain" role="status"></p>
    <p class="rj-hint">Untick anything that is not exactly true. New words are marked.</p>
    <ul class="ai-l">${good.map((g, i) => `<li><label class="rj-check"><input type="checkbox" value="${esc(g.id)}"${g.on ? ' checked' : ''} aria-describedby="ai-${i}"><b>${esc(where.get(g.id) || 'Summary')}</b></label>
      <div id="ai-${i}"><p>${changed(g.before, g.after).map(c => c.isNew ? `<ins>${esc(c.text)}</ins>` : esc(c.text)).join(' ')}</p>
      <p class="rj-hint"><span class="rj-sr">Your line now: </span>${esc(g.before)}</p>${g.drop ? `<p class="rj-status rj-status--warn">Lowers the match by ${g.drop}</p>` : ''}</div></li>`).join('')}</ul>${refused}`;
  aiShow('review');
  aiGain();
  $('#aiReview').closest('.rj-dialog-body').scrollTop = 0;
  $('#aiUse').focus({ preventScroll: true });
}

function aiGain() {
  const on = S.ai.good.filter(g => g.on), from = S.score.total, to = scoreOf(withAi(S.overrides, on));
  $('#aiGain').textContent = !on.length ? 'Nothing ticked.' : to === from ? `The match stays at ${from} of 100.` : `The match goes from ${from} to ${to} of 100.`;
  $('#aiUse').textContent = on.length ? `Use ${on.length} rewrite${on.length > 1 ? 's' : ''}` : 'Use none';
  $('#aiUse').disabled = !on.length;
}

function aiAction(act) {
  if (act === 'use') {
    const on = S.ai.good.filter(g => g.on);
    S.overrides = withAi(S.overrides, on);
    S.ai.good = S.ai.good.filter(g => !g.on);
    if (!S.ai.good.length) S.ai = null;
    saveOverrides(); compose();
    $('#aiDlg').close();
    toast(`${on.length} rewrite${on.length > 1 ? 's' : ''} used. Each one has Undo.`);
  } else if (act === 'again') { S.ai = null; aiRun(); }
  else if (act === 'link') aiLink();
  else $('#aiDlg').close(); // stop and close: closing also stops a request that is still running
}

// ---------------------------------------------------------------- exports

// The company named in the JD, if it states one plainly.
function companyOf(text) {
  const NOT = /^(the|our|us|you|we|this|a|an|role|team|company|position|job|opportunity|about|who|what)$/i;
  const W = "[A-Z][A-Za-z0-9&.'-]*(?:[ \\t]+(?:[A-Z][A-Za-z0-9&.'-]*|of|and|&))*";
  const pats = [
    new RegExp(`(?:^|\\n)\\s*(?:company|organi[sz]ation|employer|client)\\s*(?:name)?\\s*[:\\-–]\\s*(${W})`, 'i'),
    new RegExp(`(?:^|\\n)[ \\t]*[Aa]bout[ \\t]+(?:us[ \\t]*[:\\-–][ \\t]*)?(${W})[ \\t]*(?:\\n|:|$)`),
    new RegExp(`\\bjoin\\s+(?:the\\s+team\\s+at\\s+)?(${W})`),
    new RegExp(`\\b(?:at|with)\\s+(${W})(?:,|\\.|\\s+(?:we|is|are|you|where|has|as))`)
  ];
  for (const p of pats) {
    const m = text.match(p);
    if (!m) continue;
    const words = m[1].trim().split(/\s+/).filter(w => !NOT.test(w));
    if (words.length && words.join(' ').length > 1 && !NOT.test(m[1].trim())) return words.slice(0, 4).join(' ');
  }
  return '';
}
function stamp(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}`;
}
const safe = (x) => x.replace(/[^A-Za-z0-9&+-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
function defaultName() {
  const name = safe(S.resume.person.name);
  const co = S.jd ? safe(companyOf($('#jdInput').value)) : '';
  const t = S.jd && S.jd.title ? safe(S.jd.title.text).split('_').slice(0, 5).join('_') : '';
  return [name, 'Resume', co, t, stamp()].filter(Boolean).join('_');
}
function fileBase() {
  const typed = $('#fileName').value.trim().replace(/\.(docx|pdf)$/i, '');
  return safe(typed) || defaultName();
}
function refreshFileName() {
  const saved = S.hash && store.get('fn.' + S.hash, '');
  $('#fileName').value = saved || defaultName();
}

function downloadDocx() {
  const blob = new Blob([S.docx], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileBase() + '.docx';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Downloaded ' + a.download);
}

function downloadPdf() {
  const blob = new Blob([buildPdf(S.resume)], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileBase() + '.pdf';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Downloaded ' + a.download);
}

// Ctrl+P / Cmd+P prints only the resume. Page margins are zero so the browser has nowhere to put its
// header and footer; the repeating table header and footer give every page its top and bottom space.
function fillPrintRoot() {
  if (!S.resume) { $('#printRoot').innerHTML = ''; return; }
  const r = S.resume, p = r.person;
  $('#printRoot').innerHTML = `<table class="pt" role="presentation"><thead><tr><td><div class="pt-sp"></div></td></tr></thead>
    <tfoot><tr><td><div class="pt-sp"></div></td></tr></tfoot><tbody><tr><td class="pt-body"><h1>${esc(p.name)}</h1><p class="headline">${esc(r.headline)}</p>
    <p class="contact">${[p.location, p.email, p.email2, p.phone, p.linkedin, p.website].filter(Boolean).map(esc).join(' | ')}</p>
    <h2>Summary</h2><p>${esc(r.summary)}</p>
    <h2>Skills</h2>${r.skills.map(g => `<p><b>${esc(g.label)}:</b> ${g.items.map(i => esc(i.label)).join(', ')}</p>`).join('')}
    <h2>Work Experience</h2>${r.roles.filter(x => x.bullets.length).map(role => `<h3>${esc(role.title)}</h3>
      <div class="meta">${esc([role.company, role.location, role.dates].join(' | '))}${role.client ? ' | <i>Client: ' + esc(role.client) + '</i>' : ''}</div>
      <ul>${role.bullets.map(b => `<li>${esc(b.text)}</li>`).join('')}</ul>`).join('')}
    <h2>Education</h2>${r.education.map(e => `<p><b>${esc(e.degree)}</b>, ${esc(e.school)}, ${esc(e.year)}</p>`).join('')}
    <h2>Certifications</h2>${r.certifications.map(c => `<p>${esc(c.name)}${c.issuer ? ', ' + esc(c.issuer) : ''}</p>`).join('')}
    </td></tr></tbody></table>`;
}

async function copyText() {
  try { await navigator.clipboard.writeText(S.engine.resumeText(S.resume)); toast('Copied as plain text'); }
  catch { toast('Copy was blocked by the browser.'); }
}

// ---------------------------------------------------------------- dialogs

function openProfile() {
  const d = $('#profileDlg');
  const f = $('#contactForm');
  for (const k of CONTACT_KEYS) f.querySelector(`[name="${k}"]`).value = S.profile.person[k] || '';
  $('#profileJson').value = JSON.stringify(S.profile, null, 2);
  $('#profileMsg').textContent = store.get('profile', null) ? 'Using your edited profile, saved in this browser.' : 'Contact details and edits are saved in this browser only, never in the repository.';
  $('#profileBackup').hidden = !store.get('profileBackup', null);
  $('#profileMsg').classList.remove('rj-error');
  $('#profileJson').removeAttribute('aria-invalid');
  d.showModal();
}

function profileError(msg) {
  $('#profileMsg').textContent = msg; $('#profileMsg').classList.add('rj-error');
  $('#profileJson').setAttribute('aria-invalid', 'true'); $('#profileJson').focus();
}

function saveProfile() {
  let p;
  try { p = JSON.parse($('#profileJson').value); }
  catch (e) { profileError('JSON error: ' + e.message); return; }
  const f = $('#contactForm');
  const fields = {};
  for (const k of CONTACT_KEYS) fields[k] = f.querySelector(`[name="${k}"]`).value;
  const strip = (x) => JSON.stringify({ ...x, person: null });
  const edited = strip(p) !== strip(S.profile);
  p.person = { ...(p.person || {}), ...fields };
  let test;
  try { test = createEngine({ skillsTxt: S.data.skillsTxt, profile: p, rules: S.data.rules, userSkills: S.userSkills }); }
  catch (e) { profileError('Profile error: ' + e.message); return; }
  $('#profileJson').removeAttribute('aria-invalid');
  if (edited) {
    p.version = S.data.profile.version;
    if (!store.set('profile', { ...p, person: S.data.profile.person })) toast('Browser storage is unavailable; the change lasts until you close this tab.');
  }
  saveContact(fields);
  rebuild();
  if (S.jd) analyse(false);
  const w = test.pidx.warnings;
  $('#profileMsg').classList.toggle('rj-error', w.length > 0);
  $('#profileMsg').textContent = w.length ? `Saved with ${w.length} warning${w.length > 1 ? 's' : ''}: ${w.slice(0, 2).join('; ')}` : 'Saved.';
  $('#profileJson').value = JSON.stringify(S.profile, null, 2);
}

function renderLibrary() {
  const us = S.userSkills, ig = [...S.ignored], ai = store.get('ai', {});
  $('#libraryBody').innerHTML = `
    <h3>AI rewrite</h3>
    <p class="rj-hint">${ai.token ? `Connected to ${esc(ai.url.replace(/^https?:\/\//, ''))}. Your NVIDIA key, the model and the daily limit are in that dashboard.` : 'Not connected. Tailor works fully without it. To connect, press Rewrite with AI on the Resume pane.'}</p>
    ${ai.token ? `<p class="rj-row line"><a class="rj-btn rj-btn--small" href="${esc(ai.url)}" target="_blank" rel="noopener noreferrer">Open dashboard</a><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" id="aiForget">Disconnect</button></p>` : ''}
    <h3>Private names</h3>
    <p class="rj-hint">${S.data.rules.confidentialHashes.length ? `On. A resume line that contains one of the ${S.data.rules.confidentialHashes.length} names on your list is stopped or marked.` : 'Off. Choose the file private-names.json from your private blog repository, and Tailor stops or marks any resume line that names something on it.'} The list stays in this browser.</p>
    <p class="rj-row line"><button type="button" class="rj-btn rj-btn--small" id="namesPick">${S.data.rules.confidentialHashes.length ? 'Replace the list' : 'Choose the list'}</button>${S.data.rules.confidentialHashes.length ? '<button type="button" class="rj-btn rj-btn--quiet rj-btn--small" id="namesForget">Remove</button>' : ''}<input type="file" id="namesFile" accept="application/json,.json" aria-label="List of private names" hidden></p>
    <h3>Extended library</h3>
    <p class="rj-hint">About 31,000 extra skill names from the open-source SkillNER project (originally Lightcast Open Skills). They help recognise rare tools and niche skills. Downloaded once from GitHub (7 MB) and cached in this browser. Matches from it count for less than the core library.</p>
    <p class="rj-row line"><button type="button" class="rj-btn rj-btn--small" id="extToggle">${S.extOn ? 'Turn off' : 'Turn on'}</button><span class="rj-hint">${esc(S.extOn ? S.extStatus || 'On' : 'Off')}</span></p>
    <h3>Skills you added (${us.length})</h3>
    ${us.length ? `<ul class="rj-list">${us.map((u, i) => `<li><span><b>${esc(u.name)}</b>${u.aliases?.length ? ' · ' + esc(u.aliases.join(', ')) : ''} <span class="rj-hint">${esc(u.cat || '')}</span></span><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-rm-skill="${i}" aria-label="Remove ${esc(u.name)}">Remove</button></li>`).join('')}</ul>` : '<p class="rj-hint">None yet. Add them from “Terms not in the library”.</p>'}
    <h3>Ignored terms (${ig.length})</h3>
    ${ig.length ? `<ul class="rj-list">${ig.map(k => `<li><span>${esc(k)}</span><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-unignore="${esc(k)}" aria-label="Restore ${esc(k)}">Restore</button></li>`).join('')}</ul>` : '<p class="rj-hint">None.</p>'}
    <h3>Job description history</h3>
    <p class="rj-hint">${S.corpus.n} JD${S.corpus.n === 1 ? '' : 's'} seen. From five onwards, skills that appear in almost every JD count for less and rare ones for more.</p>
    <button type="button" class="rj-btn rj-btn--quiet rj-btn--small" id="clearCorpus" ${S.corpus.n ? '' : 'disabled'}>Clear history</button>
    <p class="rj-hint end">To make additions permanent for everyone who opens this page, add them to <span>tailor/data/skills.txt</span> in the repository.</p>`;
}

function libChanged() {
  store.set('userSkills', S.userSkills);
  store.set('ignored', [...S.ignored]);
  rebuild();
  if (S.jd) analyse(false);
  renderLibrary();
}

// ---------------------------------------------------------------- wiring

// panes, messages, field errors and the theme come from the design system (../assets/rj/ui.js)
const { toast, fieldError, clearError, show: showPane } = window.RJ;

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Drawing a pane again must not throw a keyboard user back to the top of the page.
function keepFocus(box, draw) {
  const a = document.activeElement, li = a && box.contains(a) ? a.closest('li') : null;
  const key = !a || !box.contains(a) ? '' : ['act', 'g', 'filter'].map(k => a.dataset[k] && `[data-${k}="${CSS.escape(a.dataset[k])}"]`).find(Boolean) || (a.classList.contains('rj-row-btn') ? '.rj-row-btn' : '');
  const own = li && ['id', 'gid', 'key'].map(k => li.dataset[k] && `li[data-${k}="${CSS.escape(li.dataset[k])}"] `).find(Boolean);
  draw();
  if (!key) return;
  const el = $((own || '') + key, box) || (own && $(own + 'button', box));
  if (el) el.focus({ preventScroll: true });
}

function wire() {
  $('#analyseBtn').addEventListener('click', () => analyse());
  $('#clearJd').addEventListener('click', clearJD);
  $('#jdInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) analyse(); });
  $('#editJd').addEventListener('click', () => { showRead(false); $('#jdInput').focus(); });
  $('#jdView').addEventListener('click', (e) => {
    const m = e.target.closest('mark');
    if (m && !m.dataset.id.startsWith('unk:')) focusSkill(m.dataset.id);
  });

  $('#matchBody').addEventListener('change', (e) => {
    const sel = e.target.closest('.gaps select.sug');
    if (sel) $('textarea.new', sel.closest('li')).value = sel.value;
  });
  $('#matchBody').addEventListener('click', (e) => {
    const g = e.target.closest('[data-g]');
    if (g) { gapAction(g); return; }
    const f = e.target.closest('[data-filter]');
    if (f) { S.filter = f.dataset.filter; renderMatch(); return; }
    const li = e.target.closest('.inbox li');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (li && act) {
      const term = li.dataset.term, key = li.dataset.key;
      if (act === 'ignore') { S.ignored.add(key); libChanged(); toast(`Ignoring “${term}”`); }
      else if (act === 'add') { S.userSkills.push({ name: term, cat: $('.cat', li).value, aliases: [] }); libChanged(); toast(`Added “${term}” to your library`); }
      else if (act === 'alias') { const on = li.classList.toggle('aliasing'); e.target.closest('[data-act]').setAttribute('aria-expanded', String(on)); if (on) $('.alias input', li).focus(); }
      else if (act === 'aliasSave') {
        const target = $('.alias input', li).value.trim();
        const sk = [...S.engine.tax.skills.values()].find(s => s.name.toLowerCase() === target.toLowerCase());
        if (!sk) { fieldError($('.alias input', li), 'Pick an existing skill from the list.'); return; }
        const ex = S.userSkills.find(u => u.name.toLowerCase() === sk.name.toLowerCase());
        if (ex) ex.aliases = [...new Set([...(ex.aliases || []), term])];
        else S.userSkills.push({ name: sk.name, cat: sk.cat, aliases: [term] });
        libChanged(); toast(`“${term}” now counts as ${sk.name}`);
      }
      return;
    }
    const row = e.target.closest('.row');
    if (row) focusSkill(row.dataset.id);
  });
  $('#matchBody').addEventListener('keydown', (e) => {
    const ed = e.target.closest('.gap-d');
    if (ed && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); gapAction(ed); return; }
  });

  $('#resumeBody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const li = e.target.closest('li.b');
    if (btn && li) bulletAction(li, btn.dataset.act);
    else if (btn?.dataset.act === 'unsummary') { delete S.overrides._summary; saveOverrides(); compose(); toast('Summary restored'); }
  });
  $('#resumeBody').addEventListener('change', (e) => {
    const sel = e.target.closest('.addline select');
    if (sel && sel.value) { S.overrides[sel.value] = { pin: true }; saveOverrides(); compose(); }
  });

  $('#docxBtn').addEventListener('click', downloadDocx);
  $('#fileName').addEventListener('change', () => { if (S.hash) store.set('fn.' + S.hash, $('#fileName').value.trim()); });
  $('#fileStamp').addEventListener('click', () => { if (S.hash) store.del('fn.' + S.hash); $('#fileName').value = S.resume ? defaultName() : ''; });
  $('#printBtn').addEventListener('click', downloadPdf);
  window.addEventListener('beforeprint', fillPrintRoot);
  $('#copyBtn').addEventListener('click', copyText);
  $('#resetBtn').addEventListener('click', () => { S.overrides = {}; saveOverrides(); compose(); toast('Back to the automatic selection'); });

  $('#aiBtn').addEventListener('click', openAi);
  $('#aiForm').addEventListener('submit', (e) => { e.preventDefault(); goToDashboard(); });
  window.addEventListener('hashchange', arriveFromDashboard);
  $('#aiDlg').addEventListener('click', (e) => { const b = e.target.closest('[data-ai]'); if (b) aiAction(b.dataset.ai); });
  $('#aiDlg').addEventListener('change', (e) => { if (e.target.matches('.ai-l input')) { const g = S.ai.good.find(x => x.id === e.target.value); g.on = e.target.checked; aiGain(); } });
  $('#aiDlg').addEventListener('close', () => { S.aiStop?.abort(); S.aiLink = null; clearError($('#aiUrl')); });

  $('#openProfile').addEventListener('click', openProfile);
  $('#profileSave').addEventListener('click', saveProfile);
  $('#profileReset').addEventListener('click', () => {
    store.del('profile'); S.profile = currentProfile(); rebuild(); if (S.jd) analyse(false); openProfile();
    $('#profileMsg').textContent = 'Back to the bundled profile. Your contact details were kept.';
  });
  $('#profileDownload').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(S.profile, null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'profile.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });

  $('#profileBackup').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(store.get('profileBackup', {}), null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'profile-backup.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });
  $('#resumeBody').addEventListener('submit', (e) => {
    if (!e.target.matches('.phone-ask')) return;
    e.preventDefault();
    const v = e.target.querySelector('input').value.trim();
    if (!/^[+()\d][\d\s()+\-]{6,}$/.test(v)) { fieldError(e.target.querySelector('input'), 'That does not look like a phone number. Use digits, for example +91 98765 43210.'); return; }
    saveContact({ phone: v });
    rebuild();
    if (S.jd) analyse(false);
    toast('Mobile number added. It is stored in this browser only.');
  });
  $('#openLibrary').addEventListener('click', () => { renderLibrary(); $('#libraryDlg').showModal(); });
  $('#libraryBody').addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'extToggle') {
      if (S.extOn) { S.extOn = false; store.set('ext', false); }
      else {
        t.disabled = true; t.textContent = 'Downloading…';
        const ok = await loadExtended(true);
        S.extOn = ok; store.set('ext', ok);
        if (!ok) toast(S.extStatus);
      }
      libChanged();
    } else if (t.dataset.rmSkill != null) { S.userSkills.splice(Number(t.dataset.rmSkill), 1); libChanged(); }
    else if (t.dataset.unignore != null) { S.ignored.delete(t.dataset.unignore); libChanged(); }
    else if (t.id === 'namesPick') $('#namesFile').click();
    else if (t.id === 'namesForget') { store.del('names'); S.data.rules.confidentialHashes = []; libChanged(); toast('The list was removed from this browser.'); }
    else if (t.id === 'aiForget') { store.del('ai'); renderLibrary(); toast('Disconnected in this browser'); }
    else if (t.id === 'clearCorpus') { S.corpus = { n: 0, df: {}, seen: [] }; store.set('corpus', S.corpus); rebuild(); renderLibrary(); }
  });
  $('#libraryBody').addEventListener('change', async (e) => {
    if (e.target.id !== 'namesFile' || !e.target.files[0]) return;
    let list; try { list = JSON.parse(await e.target.files[0].text()).hashes; } catch { /* said below */ }
    if (!Array.isArray(list) || !list.length || !list.every(h => /^[0-9a-f]{64}$/.test(h))) { toast('That file is not a list of private names. Choose private-names.json.'); return; }
    if (!store.set('names', list)) { toast('This browser does not allow saving, so the list cannot be kept.'); return; }
    S.data.rules.confidentialHashes = list; libChanged(); toast('The check for private names is on.');
  });
  $$('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
}

boot();
