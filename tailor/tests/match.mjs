// node tailor/tests/match.mjs
// Scoring, alternatives, hard requirements and weaving: the behaviour the Match pane relies on.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../js/engine.js';
import { findTerms } from '../js/text.js';
import { privateNames } from '../../tools/names.mjs';
const NAMES = privateNames();

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const rules = JSON.parse(read('data/rules.json'));
const engine = createEngine({ skillsTxt: read('data/skills.txt'), profile: JSON.parse(read('data/profile.json')), rules });
let failures = 0;
const ok = (cond, msg) => { if (!cond) { failures++; console.log('  FAIL ' + msg); } };
const run = (text, overrides) => { const { jd, match } = engine.analyze(text); const resume = engine.compose(jd, match, { overrides }); return { jd, match, resume, score: engine.score(jd, match, resume) }; };

// "one of" lists are a single requirement
{
  const { jd, match, score } = run('Project Manager\n\nRequirements\n- Experience with Jira, Asana or Smartsheet\n- Kubernetes and Snowflake\n- Strong stakeholder management');
  ok(jd.anyOf.length === 1 && jd.anyOf[0].ids.length === 3, `one alternative group expected, got ${JSON.stringify(jd.anyOf.map(g => g.ids))}`);
  ok(match.rows.find(r => r.name === 'Asana')?.altOf === 'Jira', 'Asana should be released by Jira');
  ok(!score.missing.some(m => m.name === 'Asana'), 'a met alternative must not be listed as missing');
  ok(score.missing.some(m => m.name === 'Kubernetes') && score.missing.some(m => m.name === 'Snowflake'), '"A and B" must stay two requirements');
}
// hard requirements are checked against the profile, not guessed
{
  const { score } = run("Program Manager\n\nRequirements\n- 15+ years of experience\n- Bachelor's degree in engineering\n- PMP certification is mandatory\n- Hybrid, 3 days a week in Pune");
  const by = Object.fromEntries(score.checks.map(c => [c.type, c.ok]));
  ok(by.experience === false, 'too few years must fail'); ok(by.degree === true, 'degree must pass');
  ok(by.certification === false, 'PMP must not be claimed'); ok(by.location === null, 'location is the owner\'s call');
}
// modern headings
{
  const { jd } = run("AI Program Manager\n\nYou may be a good fit if you\n- Know agentic AI and LLM evaluation\n\nStrong candidates may also have\n- Knowledge of ISO 42001");
  ok(jd.sections.some(s => s.type === 'req') && jd.sections.some(s => s.type === 'pref'), 'modern headings not recognised');
  ok(jd.skills.find(s => s.id === 'iso-42001')?.must === false, 'a "may also have" skill is not a must');
}
for (const f of readdirSync(join(root, 'tests/jds'))) {
  const text = read('tests/jds/' + f);
  const a = run(text);
  const name = f.replace('.txt', '');
  ok(a.score.total >= 0 && a.score.total <= 100, name + ' score out of range');
  let used = 0;
  for (const m of a.score.missing) {
    const row = a.match.rows.find(r => r.id === m.id);
    for (const o of engine.weave(row, a.jd, a.resume, {})) {
      used++;
      ok(o.after.toLowerCase().includes(o.phrase.toLowerCase()), `${name}: phrase missing from "${o.after}"`);
      ok(/[.]$/.test(o.after) && !/\s[,.;:]|,,|\(\s|  /.test(o.after), `${name}: punctuation in "${o.after}"`);
      ok(o.after.length <= rules.weave.maxLength, `${name}: too long`);
      // nothing but the phrase and its joining words may be new
      const extra = o.after.replace(o.phrase, '').split(/\W+/).filter(w => w && !new RegExp(`\\b${w}\\b`, 'i').test(o.before));
      ok(extra.every(w => /^(using|with|including|as|part|of|in|line|covering)$/i.test(w)), `${name}: invented words ${extra}`);
      ok(!findTerms(o.after, NAMES).length, `${name}: confidential term`);
      ok(!engine.profile.achievements.find(x => x.id === o.bullet)?.noWeave, `${name}: story line offered`);
    }
  }
  // accepting the first real suggestion must raise the score; repeating a word must not
  const first = a.score.missing.map(m => ({ m, o: engine.weave(a.match.rows.find(r => r.id === m.id), a.jd, a.resume, {})[0] })).find(x => x.o);
  if (first) {
    const b = run(text, { [first.o.bullet]: { text: first.o.after, pin: true } });
    ok(b.score.rows.find(r => r.id === first.m.id)?.state === 'proven', `${name}: ${first.m.name} not proven after weaving`);
    ok(b.score.total >= a.score.total, `${name}: score fell from ${a.score.total} to ${b.score.total}`);
    const c = run(text, { [first.o.bullet]: { text: first.o.after.replace(/\.$/, `, ${first.o.phrase}, ${first.o.phrase}.`), pin: true } });
    ok(c.score.total === b.score.total, `${name}: repetition changed the score`);
  }
  console.log(`${name}: ${a.score.band} ${a.score.total}, ${a.score.missing.length} to work in, ${used} suggestions`);
}
console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
