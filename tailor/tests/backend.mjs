// WRANGLER=<path to the wrangler command> node tailor/tests/backend.mjs
// Runs the real backend in Cloudflare's local runtime, with a stand-in for NVIDIA.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = join(dirname(fileURLToPath(import.meta.url)), '../backend');
let failures = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { failures++; console.log('  FAIL ' + m); } };

const KEY = 'nvapi-' + 'k'.repeat(40), PASS = 'correct horse battery', SITE = 'https://itsrj.in';
let mode = 'ok', asked = [];
const fake = createServer(async (q, r) => {
  let b = ''; for await (const c of q) b += c; const body = b && JSON.parse(b);
  asked.push({ path: q.url, auth: q.headers.authorization, body });
  const say = (s, d) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(d)); };
  if (q.url === '/v1/models') return say(200, { data: ['meta/llama-3.3-70b-instruct', 'nvidia/nv-embed-v1', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'zz/other-instruct', 'openai/gpt-oss-120b'].map(id => ({ id })) });
  if (q.headers.authorization !== 'Bearer ' + KEY) return say(401, {});
  if (mode !== 'ok' && mode !== 'short') return say(mode, {});
  if (/nemotron/.test(body.model)) return say(404, {}); // listed, but not offered to this key
  if (mode === 'short' && body.max_tokens > 5000) return say(400, {});
  if (!body.stream) return say(200, { choices: [{ message: { content: 'ready' } }] });
  r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n');
});
await new Promise(d => fake.listen(0, d));
const free = () => new Promise(d => { const x = createServer().listen(0, () => { const { port } = x.address(); x.close(() => d(port)); }); });
const make = async (password) => {
  const port = await free(), data = mkdtempSync(join(tmpdir(), 'tailor-ai-')), origin = `http://localhost:${port}`;
  const p = spawn(process.env.WRANGLER || 'wrangler', ['dev', '--port', port, '--inspector-port', await free(), '--persist-to', data, '--show-interactive-dev-session=false', '--var', `NVIDIA_API:http://127.0.0.1:${fake.address().port}/v1`, '--var', `DASHBOARD_PASSWORD:${password}`], { cwd: dir, detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  let log = ''; for (const o of [p.stdout, p.stderr]) o.on('data', d => { log += d; });
  for (let i = 0; !/Ready on/.test(log); i++) { if (i > 300) throw new Error('did not start: ' + log.slice(-800)); await new Promise(d => setTimeout(d, 100)); }
  return { origin, data, stop: () => { process.kill(-p.pid, 'SIGTERM'); } };
};
const [mf, weak] = await Promise.all([make(PASS), make('short')]), H = mf.origin; let jar = '';
const go = async (method, path, body, h = {}) => { const r = await fetch(H + path, { method, headers: { origin: H, cookie: jar, 'cf-connecting-ip': '1.1.1.1', ...h }, ...(body && { body: JSON.stringify(body) }) }); const text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch { /* a stream */ } return { s: r.status, d, text, h: r.headers }; };

// nothing works before signing in
for (const [m, p] of [['GET', 'state'], ['POST', 'key'], ['DELETE', 'key'], ['GET', 'models'], ['POST', 'model'], ['POST', 'limit'], ['POST', 'devices'], ['DELETE', 'devices']]) ok((await go(m, '/api/' + p, m === 'GET' ? null : { key: KEY })).s === 401, `${m} ${p} without signing in`);
ok((await go('POST', '/api/login', { password: 'wrong' })).s === 401, 'wrong password');
const inn = await go('POST', '/api/login', { password: PASS }); const set = inn.h.get('set-cookie') || '';
ok(inn.s === 200 && /HttpOnly; Secure; SameSite=Strict/.test(set), 'sign in ' + set); jar = set.split(';')[0];
ok((await go('POST', '/api/limit', { limit: 5 }, { origin: 'https://evil.example' })).s === 403, 'a request from another site');
ok(!inn.d.ready && !inn.d.key, 'empty at first');

// the key: format, refusal, search for a model that answers, never sent back
ok(/nvapi-/.test((await go('POST', '/api/key', { key: 'sk-x' })).d.error.message), 'format');
const no = await go('POST', '/api/key', { key: 'nvapi-' + 'z'.repeat(40) }); ok(no.s === 502 && /did not accept/.test(no.d.error.message) && !(await go('GET', '/api/state')).d.key, 'a refused key is not saved');
asked = []; const yes = await go('POST', '/api/key', { key: ' ' + KEY + ' ' });
ok(yes.s === 200 && yes.d.ready && yes.d.model === 'openai/gpt-oss-120b' && yes.d.key.end === 'kkkk', 'first working model: ' + yes.text);
ok(!yes.text.includes('nvapi') && !(await go('GET', '/api/state')).text.includes(KEY), 'the key came back');
const files = (d) => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : [p]; });
const stored = files(mf.data).filter(f => /sqlite/.test(f)); ok(stored.length && stored.every(f => !readFileSync(f).includes(KEY)), 'the key is stored in the clear, or nothing is stored');
const ml = (await go('GET', '/api/models')).d.models; ok(!ml.some(x => /embed/.test(x)) && /nemotron/.test(ml[0]), 'models ' + ml);
ok((await go('POST', '/api/model', { model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' })).s === 502 && (await go('GET', '/api/state')).d.model === 'openai/gpt-oss-120b', 'a model that does not answer is not saved');
ok((await go('POST', '/api/model', { model: 'meta/llama-3.3-70b-instruct' })).d.model === 'meta/llama-3.3-70b-instruct', 'change model');
for (const x of [0, 501, 1.5, 'a']) ok((await go('POST', '/api/limit', { limit: x })).s === 400, 'limit ' + x);
ok((await go('POST', '/api/limit', { limit: 3 })).d.limit === 3, 'limit');

// a device
const link = (await go('POST', '/api/devices', { name: 'Phone' })).d.go, tok = link.split('~')[1];
ok(link.startsWith(SITE + '/tailor/#connect=' + encodeURIComponent(H) + '~') && tok.length === 43, 'link ' + link);
const dev = (m, p, body, t = tok) => go(m, p, body, { origin: SITE, cookie: '', authorization: 'Bearer ' + t });
const st = await dev('GET', '/api/tailor'); ok(st.d.ready && st.d.limit === 3 && !('key' in st.d) && !('devices' in st.d), 'device state ' + st.text); ok(st.h.get('access-control-allow-origin') === SITE, 'cors');
ok((await dev('GET', '/api/tailor', null, 'x'.repeat(43))).s === 401, 'a made-up token');
ok((await dev('GET', '/api/state')).s === 401, 'a device must not reach the dashboard');
ok(!(await go('GET', '/api/tailor', null, { origin: 'https://evil.example', authorization: 'Bearer ' + tok })).h.get('access-control-allow-origin'), 'cors for another site');
const pre = await go('OPTIONS', '/api/rewrite', null, { origin: SITE }); ok(pre.s === 204 && /authorization/.test(pre.h.get('access-control-allow-headers')), 'preflight');

// rewrites: passed through, counted, limited, and not counted when NVIDIA fails
asked = []; const w = await dev('POST', '/api/rewrite', { system: 'S', user: 'U' });
ok(w.s === 200 && /event-stream/.test(w.h.get('content-type')) && /"hi"/.test(w.text) && asked[0].body.messages[1].content === 'U' && asked[0].auth === 'Bearer ' + KEY, 'rewrite ' + w.text);
for (const [m, re] of [[401, /did not accept/], [403, /refused/], [404, /does not offer/], [422, /could not take/], [429, /limiting/], [500, /busy/]]) { mode = m; const r = await dev('POST', '/api/rewrite', { system: 'S', user: 'U' }); ok(r.s >= 500 && re.test(r.d.error?.message || ''), `${m}: ${r.text}`); }
ok((await dev('GET', '/api/tailor')).d.used === 1, 'failures are not counted');
mode = 'short'; ok((await dev('POST', '/api/rewrite', { system: 'S', user: 'U' })).s === 200, 'a model that allows only shorter answers'); mode = 'ok';
ok((await dev('POST', '/api/rewrite', { system: 'S', user: 'x'.repeat(90000) })).s === 413 && (await dev('POST', '/api/rewrite', { user: 5 })).s === 400, 'odd requests');
await Promise.all([1, 2, 3].map(() => dev('POST', '/api/rewrite', { system: 'S', user: 'U' })));
const over = await dev('POST', '/api/rewrite', { system: 'S', user: 'U' }); ok(over.s === 429 && /limit of 3/.test(over.d.error.message) && (await dev('GET', '/api/tailor')).d.used === 3, 'three at once go no further than the limit: ' + over.text);

// removing
const id = (await go('GET', '/api/state')).d.devices[0]; ok(id.name === 'Phone' && !id.hash, 'device list'); await go('DELETE', '/api/devices', { id: id.id }); ok((await dev('GET', '/api/tailor')).s === 401, 'a removed device');
ok(!(await go('DELETE', '/api/key', {})).d.ready, 'key removed');
await go('POST', '/api/logout', {}); ok((await go('GET', '/api/state')).s === 401, 'signed out for good');
jar = ''; for (let i = 0; i < 5; i++) await go('POST', '/api/login', { password: 'no' + i });
ok((await go('POST', '/api/login', { password: PASS })).s === 429, 'locked after five wrong passwords'); 
const wr = await fetch(weak.origin + '/api/state'); ok(wr.status === 503 && /12 characters/.test(await wr.text()), 'a short password');
const page = await fetch(H + '/'); ok(page.status === 200 && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') || '') && /noindex/.test(page.headers.get('x-robots-tag') || ''), 'the dashboard page and its headers');
for (const x of [mf, weak]) { x.stop(); rmSync(x.data, { recursive: true, force: true }); } fake.close();
console.log(failures ? `${failures} of ${n} failed` : `ok: ${n} checks`); process.exit(failures ? 1 : 0);
