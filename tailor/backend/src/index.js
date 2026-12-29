// Tailor's private backend. Two callers:
//   the dashboard (same address, signed in with a password): add the NVIDIA key, choose the model, see use
//   Tailor on SITE (a connected device, with its own token): ask for one rewrite
// The NVIDIA key is stored encrypted, used only here, and never sent back to any browser.

import { DurableObject } from 'cloudflare:workers';

const HOUR = 3600e3, SESSION = 12 * HOUR, MAX_BODY = 80000;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (u) => btoa(String.fromCharCode(...new Uint8Array(u)));
const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const token = () => b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
const sha = async (s) => b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const today = () => new Date().toISOString().slice(0, 10);

class Problem extends Error { constructor(status, kind, message) { super(message); this.status = status; this.kind = kind; } }

// ---------------------------------------------------------------- the vault: one object, so counts and locks are exact

export class Vault extends DurableObject {
  get db() { return this.ctx.storage; }

  async signIn(password, from) {
    const now = Date.now(), tries = (await this.db.get('tries') || []).filter(t => now - t.at < HOUR / 4);
    if (tries.filter(t => t.from === from).length >= 5 || tries.length >= 60) return { wait: true };
    if (await sha(password) !== await sha(this.env.DASHBOARD_PASSWORD)) {
      tries.push({ at: now, from }); await this.db.put('tries', tries); return {};
    }
    const id = token(), all = (await this.db.get('sessions') || []).filter(s => s.until > now).slice(-9);
    all.push({ hash: await sha(id), until: now + SESSION });
    await this.db.put({ sessions: all, tries: tries.filter(t => t.from !== from) });
    return { id };
  }
  async signedIn(id) { const h = await sha(id); return (await this.db.get('sessions') || []).some(s => s.hash === h && s.until > Date.now()); }
  async signOut(id) { const h = await sha(id); await this.db.put('sessions', (await this.db.get('sessions') || []).filter(s => s.hash !== h)); }

  async cipher(salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(this.env.DASHBOARD_PASSWORD), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('nvidia key') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async saveKey(key) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.cipher(salt), enc.encode(key));
    await this.db.put('key', { salt: b64(salt), iv: b64(iv), data: b64(data), end: key.slice(-4), added: Date.now() });
  }
  async key() {
    const k = await this.db.get('key'); if (!k) return '';
    try { return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(k.iv) }, await this.cipher(unb64(k.salt)), unb64(k.data))); }
    catch { return ''; } // the dashboard password was changed, so the key has to be added again
  }
  async removeKey() { await this.db.delete(['key', 'last']); }
  async set(name, value) { if (['model', 'limit', 'last'].includes(name)) await this.db.put(name, value); }

  async used() { const u = await this.db.get('used'); return u?.day === today() ? u.n : 0; }
  async state() {
    const [k, model, limit, last, devices] = await Promise.all(['key', 'model', 'limit', 'last', 'devices'].map(x => this.db.get(x)));
    const readable = !!await this.key();
    return { key: k ? { end: k.end, added: k.added, readable } : null, model: model || '', limit: limit || 30, used: await this.used(), last: last || null,
      ready: readable && !!model, devices: (devices || []).map(({ hash, ...d }) => d) };
  }

  async addDevice(name) {
    const t = token(), list = await this.db.get('devices') || [];
    if (list.length >= 20) return '';
    list.push({ id: crypto.randomUUID(), name, added: Date.now(), hash: await sha(t) });
    await this.db.put('devices', list);
    return t;
  }
  async removeDevice(id) { await this.db.put('devices', (await this.db.get('devices') || []).filter(d => d.id !== id)); }
  async device(t) {
    const h = await sha(t), list = await this.db.get('devices') || [], d = list.find(x => x.hash === h);
    if (d && !(Date.now() - d.seen < HOUR)) { d.seen = Date.now(); await this.db.put('devices', list); }
    return !!d;
  }
  /** Takes one rewrite from today's allowance and hands the worker what it needs to make the call. */
  async take() {
    const key = await this.key(), model = await this.db.get('model'), limit = await this.db.get('limit') || 30, n = await this.used();
    if (!key || !model) return { why: 'key' };
    if (n >= limit) return { why: 'limit', limit };
    await this.db.put('used', { day: today(), n: n + 1 });
    return { key, model };
  }
  async giveBack() { const n = await this.used(); if (n) await this.db.put('used', { day: today(), n: n - 1 }); }
}

// ---------------------------------------------------------------- NVIDIA

// Tried in this order when a key is added. The list NVIDIA offers changes, so each is checked before it is used.
const PREFER = [/^nvidia\/nemotron-3\.5-super/, /nemotron-[\d.]+-super/, /gpt-oss-120b/, /llama-3\.3-70b-instruct/, /nemotron.*(ultra|super)/, /mistral-(large|medium)/, /qwen.*(instruct|a\d+b)/, /llama-.*70b-instruct/, /instruct/];
const NOT_WRITERS = /embed|rerank|guard|safety|reward|retriev|parse|ocr|clip|asr|tts|parakeet|riva|translat|video|image|diffusion|flux|neva|vila|kosmos|deplot|fuyu|paligemma|vision|cod(er|e)|bge|detector|calibration|topic/i;

function explain(status, model) {
  if (status === 401) return new Problem(502, 'key', 'NVIDIA did not accept the key. Check that it was copied in full and has not been deleted or expired.');
  if (status === 403) return new Problem(502, 'key', 'NVIDIA recognised the request but refused it. The key may have expired, or your NVIDIA account may not allow its public API.');
  if (status === 402) return new Problem(502, 'key', 'This NVIDIA account has no allowance left.');
  if (status === 404 || status === 410) return new Problem(502, 'model', `NVIDIA does not offer ${model} to this key any more. Choose another model.`);
  if (status === 429) return new Problem(503, 'busy', 'NVIDIA is limiting requests for this key just now. Wait a minute, then try again.');
  if (status === 400 || status === 422) return new Problem(502, 'model', `${model} could not take this request. Choose another model.`);
  return new Problem(503, 'busy', 'NVIDIA is busy or has a fault just now. Try again in a minute, or choose another model.');
}

async function nvidia(env, key, path, body, ms) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
  try {
    return await fetch(env.NVIDIA_API + path, { method: body ? 'POST' : 'GET', signal: stop.signal, redirect: 'manual', body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${key}`, accept: body?.stream ? 'text/event-stream' : 'application/json', ...(body && { 'content-type': 'application/json' }) } });
  } catch { throw new Problem(503, 'busy', stop.signal.aborted ? 'NVIDIA took too long to answer. Try again, or choose another model.' : 'NVIDIA could not be reached. Try again in a minute.'); }
  finally { clearTimeout(timer); }
}

async function writers(env, key) {
  const r = await nvidia(env, key, '/models', null, 15000);
  if (r.status !== 200) throw explain(r.status);
  const ids = [...new Set(((await r.json().catch(() => ({}))).data || []).map(m => m.id).filter(id => typeof id === 'string' && !NOT_WRITERS.test(id)))];
  const rank = (id) => { const i = PREFER.findIndex(p => p.test(id)); return i < 0 ? 99 : i; };
  return ids.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

async function tryModel(env, key, model) {
  const r = await nvidia(env, key, '/chat/completions', { model, messages: [{ role: 'user', content: 'Reply with the word ready.' }], max_tokens: 32 }, 25000);
  await r.body?.cancel();
  if (r.status !== 200) throw explain(r.status, model);
}

/** The first model in the list that answers with this key. A refused key stops the search at once. */
async function pickModel(env, key, wanted) {
  const list = await writers(env, key);
  if (!list.length) throw new Problem(502, 'key', 'NVIDIA lists no writing models for this key.');
  const order = [...new Set([...(list.includes(wanted) ? [wanted] : []), ...list])].slice(0, 4);
  let last;
  for (const m of order) try { await tryModel(env, key, m); return m; } catch (e) { last = e; if (e.kind === 'key') throw e; }
  throw last;
}

// ---------------------------------------------------------------- requests

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
const cookie = (id, age) => `__Host-tailor=${id}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;

async function bodyOf(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Problem(413, 'other', 'That is too long to send.');
  try { const v = JSON.parse(text || '{}'); if (v && typeof v === 'object') return v; } catch { /* said below */ }
  throw new Problem(400, 'other', 'That request could not be read.');
}

async function dashboard(req, env, vault, url) {
  const act = `${req.method} ${url.pathname.slice(5)}`;
  if (req.method !== 'GET' && req.headers.get('origin') !== url.origin) throw new Problem(403, 'other', 'That request did not come from the dashboard.');
  const id = (req.headers.get('cookie') || '').match(/(?:^|;\s*)__Host-tailor=([\w-]+)/)?.[1];

  if (act === 'POST login') {
    const { password } = await bodyOf(req);
    const r = await vault.signIn(String(password || ''), await sha(req.headers.get('cf-connecting-ip') || 'local'));
    if (r.wait) throw new Problem(429, 'wait', 'Too many wrong passwords. Wait 15 minutes, then try again.');
    if (!r.id) throw new Problem(401, 'password', 'That is not the dashboard password.');
    return json(await vault.state(), 200, { 'set-cookie': cookie(r.id, SESSION / 1000) });
  }
  if (!id || !await vault.signedIn(id)) throw new Problem(401, 'signin', 'Sign in to the dashboard first.');
  const state = async () => json(await vault.state());

  switch (act) {
    case 'GET state': return state();
    case 'POST logout': await vault.signOut(id); return json({}, 200, { 'set-cookie': cookie('', 0) });
    case 'POST key': {
      const key = String((await bodyOf(req)).key || '').trim();
      if (!/^nvapi-[\w-]{20,}$/.test(key)) throw new Problem(400, 'key', 'That does not look like an NVIDIA key. It starts with nvapi- and has no spaces.');
      const model = await pickModel(env, key, (await vault.state()).model);
      await vault.saveKey(key); await vault.set('model', model); await vault.set('last', { at: Date.now(), ok: true, text: 'Key checked' });
      return state();
    }
    case 'DELETE key': await vault.removeKey(); return state();
    case 'GET models': { const key = await vault.key(); return json({ models: key ? await writers(env, key) : [] }); }
    case 'POST model': {
      const model = String((await bodyOf(req)).model || ''), key = await vault.key();
      if (!key) throw new Problem(400, 'key', 'Add your NVIDIA key first.');
      if (!/^[\w.\/-]{3,120}$/.test(model)) throw new Problem(400, 'model', 'Choose a model from the list.');
      await tryModel(env, key, model); await vault.set('model', model); await vault.set('last', { at: Date.now(), ok: true, text: 'Model checked' });
      return state();
    }
    case 'POST limit': {
      const n = Number((await bodyOf(req)).limit);
      if (!Number.isInteger(n) || n < 1 || n > 500) throw new Problem(400, 'limit', 'Use a whole number from 1 to 500.');
      await vault.set('limit', n); return state();
    }
    case 'POST devices': {
      const t = await vault.addDevice(String((await bodyOf(req)).name || 'Browser').slice(0, 60));
      if (!t) throw new Problem(400, 'device', 'Twenty devices are connected already. Remove one first.');
      return json({ go: `${env.SITE}/tailor/#connect=${encodeURIComponent(url.origin)}~${t}` });
    }
    case 'DELETE devices': await vault.removeDevice(String((await bodyOf(req)).id || '')); return state();
  }
  throw new Problem(404, 'other', 'Not found.');
}

async function tailor(req, env, vault, url, cors) {
  const t = (req.headers.get('authorization') || '').match(/^Bearer ([\w-]{40,60})$/)?.[1];
  if (!t || !await vault.device(t)) throw new Problem(401, 'device', 'This device is not connected any more. Connect it again from your dashboard.');
  if (req.method === 'GET') { const s = await vault.state(); return json({ ready: s.ready, model: s.model, used: s.used, limit: s.limit }, 200, cors); }
  const { system, user } = await bodyOf(req);
  if (typeof system !== 'string' || typeof user !== 'string' || !user) throw new Problem(400, 'other', 'That request could not be read.');
  const go = await vault.take();
  if (go.why === 'key') throw new Problem(409, 'setup', 'Your dashboard has no working NVIDIA key yet. Add one there first.');
  if (go.why === 'limit') throw new Problem(429, 'limit', `Today's limit of ${go.limit} rewrites is used up. It starts again at midnight UTC, or you can raise it in your dashboard.`);
  const ask = (max_tokens) => nvidia(env, go.key, '/chat/completions', { model: go.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.3, max_tokens, stream: true }, 120000);
  try {
    let r = await ask(16000);
    if (r.status === 400) { await r.body?.cancel(); r = await ask(4096); } // some models allow only a shorter answer
    if (r.status !== 200) { await r.body?.cancel(); throw explain(r.status, go.model); }
    await vault.set('last', { at: Date.now(), ok: true, text: 'Rewrite answered' });
    return new Response(r.body, { headers: { 'content-type': r.headers.get('content-type') || 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...cors } });
  } catch (e) {
    await vault.giveBack(); await vault.set('last', { at: Date.now(), ok: false, text: e instanceof Problem ? e.message : 'The rewrite failed.' });
    throw e;
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), forTailor = url.pathname === '/api/tailor' || url.pathname === '/api/rewrite';
    const cors = forTailor && req.headers.get('origin') === env.SITE ? { 'access-control-allow-origin': env.SITE, vary: 'origin' } : {};
    try {
      if (forTailor && req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400' } });
      if ((env.DASHBOARD_PASSWORD || '').length < 12) throw new Problem(503, 'setup', 'This backend has no dashboard password yet, or it is shorter than 12 characters. Set the secret DASHBOARD_PASSWORD in Cloudflare.');
      const vault = env.VAULT.get(env.VAULT.idFromName('one'));
      if (forTailor) {
        if (req.method !== (url.pathname === '/api/tailor' ? 'GET' : 'POST')) throw new Problem(404, 'other', 'Not found.');
        return await tailor(req, env, vault, url, cors);
      }
      if (url.pathname.startsWith('/api/')) return await dashboard(req, env, vault, url);
      throw new Problem(404, 'other', 'Not found.');
    } catch (e) {
      const p = e instanceof Problem ? e : new Problem(500, 'other', 'The backend had a fault. Try again.');
      return json({ error: { kind: p.kind, message: p.message } }, p.status, cors);
    }
  }
};
