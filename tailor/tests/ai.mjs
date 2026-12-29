// node tailor/tests/ai.mjs
// The optional AI rewrite without a backend or a network: what would be sent, how answers and errors are read,
// and which rewrites the checks turn down.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../js/engine.js';
import { AiError, askAi, backendUrl, buildRequest, changed, connectionFrom, figures, linesIn, problemsWith, redact, review, sourceLines } from '../js/ai.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const profile = JSON.parse(read('data/profile.json')), rules = JSON.parse(read('data/rules.json'));
const engine = createEngine({ skillsTxt: read('data/skills.txt'), profile, rules });
let failures = 0, n = 0;
const ok = (cond, msg) => { n++; if (!cond) { failures++; console.log('  FAIL ' + msg); } };

// a line as the app would hand it over
const lineOf = (id) => {
  const a = profile.achievements.find(x => x.id === id);
  const L = sourceLines({ resume: { summary: 'S.', roles: [{ bullets: [{ id, text: a.text }] }] }, match: { rows: [] }, engine });
  return L.find(l => l.id === id);
};
const ship = lineOf('bdo-commission-ship');
const says = (text, line = ship) => problemsWith(text, line, engine);

// honest rewordings pass
for (const t of [
  "Led program delivery of a statutory commission's case-management platform from kick-off to go-live in about a month, across four organisations with no reporting line between them, by cutting five sprints to two.",
  "Delivered a statutory commission's case-management platform in about a month, cutting the plan from five sprints to two and building the modules in parallel with four organisations.",
  "Managed delivery of a case-management platform for a statutory commission across four organisations, from kick-off to go-live in about a month, by cutting five sprints to two."
]) ok(!says(t).length, `honest wording was turned down: ${says(t).join('; ')} | ${t}`);

// invented facts do not
const bad = [
  ['lost figure', /leaves out/, "Led delivery of a statutory commission's case-management platform from kick-off to go-live, building the modules in parallel."],
  ['figure', /figure/, "Led delivery of a statutory commission's case-management platform across four organisations in about a month, cutting five sprints to two and saving 30% of the budget."],
  ['figure in words', /figure/, "Led delivery of a statutory commission's case-management platform across seven organisations in about a month, cutting five sprints to two."],
  ['scale', /figure/, "Led delivery of a statutory commission's case-management platform for 2 million users across four organisations."],
  ['skill', /skill/, "Led delivery of a statutory commission's case-management platform on Kubernetes and Terraform across four organisations in about a month, cutting five sprints to two."],
  ['name', /new|skill/, "Led delivery of a statutory commission's case-management platform with Deloitte across four organisations in about a month, cutting five sprints to two."],
  ['claim', /bigger/, "Led award-winning delivery of a statutory commission's case-management platform across four organisations in about a month, cutting five sprints to two."],
  ['filler', /filler/, "Spearheaded delivery of a statutory commission's case-management platform across four organisations in about a month, cutting five sprints to two."],
  ['drift', /far from|bigger|skill/, 'Championed citizen happiness through thoughtful conversations, inspiring colleagues, nurturing curiosity and celebrating progress.']
];
for (const [k, re, t] of bad) ok(says(t).some(w => re.test(w)), `${k} got through: ${says(t).join('; ') || 'no objection'}`);
const helper = { id: 'x', text: 'Supported delivery of a reporting portal for a bank.', facts: [], allowed: new Set(), terms: ['manage stakeholders'] };
ok(says('Managed delivery of a reporting portal for a bank.', helper).some(w => /bigger/.test(w)), '"supported" must not become "managed"');
ok(!says('Supported delivery of a bank reporting portal.', helper).length, 'a plain reorder must pass: ' + says('Supported delivery of a bank reporting portal.', helper).join('; '));

// figures
ok([...figures('about 40 million users, 15% profit, 1,200 sites, twelve weeks')].sort().join() === ['40000000', '15%', '1200', '12'].sort().join(), 'figures: ' + [...figures('about 40 million users, 15% profit, 1,200 sites, twelve weeks')]);
ok([...figures('40m')][0] === [...figures('40 million')][0], '40m equals 40 million');

// every line Tailor writes itself passes the same checks, for every sample job
const dir = join(root, 'tests/jds');
let lines = 0;
for (const f of readdirSync(dir)) {
  const jdText = readFileSync(join(dir, f), 'utf8');
  const { jd, match } = engine.analyze(jdText), resume = engine.compose(jd, match, {});
  const L = sourceLines({ resume, match, engine });
  for (const l of L) { lines++; const w = problemsWith(l.text, l, engine).filter(x => x !== 'is too long'); ok(!w.length, `${f} ${l.id}: own line turned down: ${w}`); }
  const person = { name: 'Rishabh Jain', email: 'someone@example.com', email2: 'second@example.com', phone: '+91 98765 43210' };
  const sent = JSON.stringify(buildRequest({ jdText: jdText + '\nContact Asha on +91 98111 22333 or asha@corp.example. Rishabh Jain someone@example.com second@example.com', lines: L, person }));
  for (const x of ['Rishabh', '98765', '98111', 'asha@', 'someone@', 'second@', profile.person.email, profile.person.email2]) ok(!sent.includes(x), `${f}: "${x}" would be sent`);
}
ok(lines > 60, 'only ' + lines + ' lines checked');
ok(redact('5000 to 10,000 users, 2019-2024') === '5000 to 10,000 users, 2019-2024', 'plain numbers stay');

// answers are sorted, dashes tidied, unknown ids and repeats ignored
{
  const good = "Led program delivery of a statutory commission's case-management platform — across four organisations — in about a month, cutting the plan from five sprints to two";
  const r = review([{ id: ship.id, text: good }, { id: ship.id, text: 'again' }, { id: 'nope', text: 'x' }], [ship], engine);
  ok(r.good.length === 1 && !r.bad.length && !/—/.test(r.good[0].after) && /\.$/.test(r.good[0].after), 'review: ' + JSON.stringify(r));
  ok(!review([{ id: ship.id, text: ship.text }], [ship], engine).good.length, 'an unchanged line is not a suggestion');
  const c = changed('Led delivery of a platform.', 'Led program delivery of a platform.');
  ok(c.filter(x => x.isNew).map(x => x.text).join() === 'program' && c.map(x => x.text).join(' ') === 'Led program delivery of a platform.', 'changed words: ' + JSON.stringify(c));
}

// addresses and the link the dashboard sends back
const T = 'a'.repeat(43);
ok(backendUrl('tailor-ai.me.workers.dev/x?y') === 'https://tailor-ai.me.workers.dev', 'an address without https');
for (const x of ['', 'hello', 'http://tailor-ai.me.workers.dev', 'javascript:alert(1)', 'https://a@b.dev', 'data:text/html,x']) ok(!backendUrl(x), `"${x}" taken as an address`);
ok(connectionFrom(`#connect=https%3A%2F%2Fa.workers.dev~${T}`)?.token === T, 'connection link');
for (const x of ['', '#connect=', `#connect=http%3A%2F%2Fa.dev~${T}`, '#connect=https%3A%2F%2Fa.dev~short', `#connect=%~${T}`]) ok(!connectionFrom(x), `"${x}" taken as a connection`);

// the lines in whatever a model writes around them
const L1 = '{"lines":[{"id":"a","text":"b {c}"}]}';
for (const x of [L1, '```json\n' + L1 + '\n```', `<think>maybe {"lines":[]} or {</think>\n${L1}`, `thinking {x}</think>${L1}`, `Here you are: ${L1} Done.`]) ok(linesIn(x)?.[0]?.text === 'b {c}', 'not read: ' + x);
ok(linesIn('no') === null && linesIn('{"lines":[') === null && linesIn('{"lines":[{"id":1}]}').length === 0, 'broken answers');

// the call, with a stand-in for the network
const link = { url: 'https://a.workers.dev', token: T }, real = globalThis.fetch;
const reply = (status, body, type = 'application/json') => async (url, init) => { ok(url.startsWith(link.url + '/api/') && init.headers.authorization === 'Bearer ' + T, 'request'); return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } }); };
const call = async (f, opt) => { globalThis.fetch = f; try { return await askAi(link, {}, opt); } catch (e) { return e; } finally { globalThis.fetch = real; } };
const sse = (text, end = 'stop') => [...text.match(/[\s\S]{1,7}/g).map(t => ({ choices: [{ delta: { content: t } }] })), { choices: [{ delta: {}, finish_reason: end }] }].map(d => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n';
let told = ''; const good = await call(reply(200, sse(L1), 'text/event-stream'), { tell: (t) => { told = t; } });
ok(good[0]?.text === 'b {c}' && told === L1, 'streamed answer ' + JSON.stringify(good));
ok((await call(reply(200, { choices: [{ message: { content: L1 }, finish_reason: 'stop' }] })))[0]?.id === 'a', 'whole answer');
for (const [f, kind, re] of [
  [reply(200, sse(L1, 'length'), 'text/event-stream'), 'other', /incomplete/], [reply(200, sse('sorry'), 'text/event-stream'), 'other', /incomplete/],
  [reply(200, 'data: {"error":{"message":"x"}}\n\n', 'text/event-stream'), 'busy', /middle/],
  [reply(401, { error: { kind: 'device', message: 'Connect again.' } }), 'device', /Connect again/], [reply(500, 'oops'), 'other', /had a fault/],
  [async () => { throw new TypeError('Failed to fetch'); }, 'offline', /Could not reach/]
]) { const e = await call(f); ok(e instanceof AiError && e.kind === kind && re.test(e.message), `${kind}: ${e.kind} ${e.message}`); }
const gone = new AbortController(); gone.abort();
ok((await call(async (u, i) => { throw i.signal.aborted ? new DOMException('x', 'AbortError') : new Error('not stopped'); }, { signal: gone.signal })).kind === 'cancelled', 'stop');

console.log(failures ? `${failures} of ${n} failed` : `ok: ${n} checks, ${lines} of Tailor's own lines pass the same rules`);
process.exit(failures ? 1 : 0);
