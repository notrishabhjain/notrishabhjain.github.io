const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
let S = null, models = null;

async function api(method, path, body) {
  let r, d;
  try { r = await fetch('/api/' + path, { method, credentials: 'same-origin', ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); d = await r.json(); }
  catch { throw Object.assign(new Error('The backend could not be reached. Check your connection, then try again.'), { kind: 'offline' }); }
  if (!r.ok) throw Object.assign(new Error(d.error?.message || 'Something went wrong. Try again.'), { kind: d.error?.kind });
  return d;
}

function fault(el, message) {
  clear(el);
  const p = document.createElement('p'); p.className = 'rj-error'; p.id = el.id + 'Error'; p.setAttribute('role', 'alert'); p.textContent = message;
  el.after(p); el.setAttribute('aria-invalid', 'true'); el.dataset.said ??= el.getAttribute('aria-describedby') || ''; el.setAttribute('aria-describedby', `${el.dataset.said} ${p.id}`.trim()); el.focus();
}
function clear(el) { $('#' + el.id + 'Error')?.remove(); el.removeAttribute('aria-invalid'); if (el.dataset.said != null) el.setAttribute('aria-describedby', el.dataset.said); }
let timer;
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('is-on'); clearTimeout(timer); timer = setTimeout(() => e.classList.remove('is-on'), 3500); }

/** Runs one action with its button busy; a fault is said beside the field it belongs to. */
async function run(btn, field, fn) {
  if (btn.getAttribute('aria-busy') === 'true') return;
  if (field) clear(field);
  btn.setAttribute('aria-busy', 'true');
  try { await fn(); }
  catch (e) { if (e.kind === 'signin') { show('in'); fault($('#password'), 'You were signed out. Sign in again.'); } else if (field) fault(field, e.message); else toast(e.message); }
  finally { btn.removeAttribute('aria-busy'); }
}

const when = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function show(view) { $('#loading').hidden = view !== 'wait'; $('#signIn').hidden = view !== 'in'; $('#board').hidden = $('#signOut').hidden = view !== 'board'; }

function draw(s, edit = false) {
  S = s; show('board');
  const k = s.key, good = k?.readable;
  $('#nowTitle').textContent = s.ready ? (s.used >= s.limit ? 'Today\'s limit is used up' : 'Ready') : k ? 'Your key needs adding again' : 'Add your NVIDIA key to start';
  $('#nowText').textContent = s.ready ? `${s.used} of ${s.limit} rewrites used today.` : k ? 'The dashboard password was changed, so the saved key can no longer be read.' : 'Then connect Tailor, and Rewrite with AI works.';
  $('#nowGo').hidden = !s.ready;
  $('#keyStatus').innerHTML = good ? '<span class="rj-status rj-status--ok">Saved</span>' : '<span class="rj-status rj-status--warn">Not added</span>';
  $('#keyText').hidden = !good; if (good) $('#keyText').textContent = `Ends in ${k.end}. Added ${when(k.added)}.`;
  const open = edit || !good; $('#keyForm').hidden = !open; $('#keyActs').hidden = open; $('#keyCancel').hidden = !good; $('#keyLabel').textContent = good ? 'New key' : 'Your key';
  $('#modelCard').hidden = $('#useCard').hidden = !good; $('#devCard').hidden = !good && !s.devices.length;
  if (good && !models) { models = []; api('GET', 'models').then(d => { models = d.models; drawModels(); }).catch(() => { models = null; }); }
  drawModels();
  const m = $('#meter'); m.style.setProperty('--v', Math.min(100, 100 * s.used / s.limit) + '%'); m.querySelector('b').textContent = `${s.used} of ${s.limit}`;
  $('#limit').value = s.limit;
  $('#last').textContent = s.last ? `Last: ${s.last.text}${/[.]$/.test(s.last.text) ? '' : '.'} ${when(s.last.at)}.` : 'Nothing used yet. The count starts again at midnight UTC.';
  $('#devText').textContent = s.devices.length ? 'Only these can ask for a rewrite. Remove one you no longer use.' : 'None yet. A device can only ask for rewrites. It never receives your key.';
  $('#devices').innerHTML = s.devices.map(d => `<li><div>${esc(d.name)}<small>Connected ${esc(when(d.added))}</small></div><button type="button" class="rj-btn rj-btn--quiet rj-btn--small" data-id="${esc(d.id)}" aria-label="Remove ${esc(d.name)}">Remove</button></li>`).join('');
}
function drawModels() {
  const list = [...new Set([S.model, ...(models || [])].filter(Boolean))];
  $('#model').innerHTML = list.map(m => `<option${m === S.model ? ' selected' : ''}>${esc(m)}</option>`).join('');
}

function deviceName() {
  const u = navigator.userAgent, b = /Edg\//.test(u) ? 'Edge' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Browser';
  const o = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : 'this device';
  return `${b} on ${o}`;
}

$('#signIn').addEventListener('submit', (e) => { e.preventDefault(); const f = $('#password'); if (!f.value) return fault(f, 'Type the password first.');
  run(e.submitter || $('#signIn button'), f, async () => { const s = await api('POST', 'login', { password: f.value }); f.value = ''; draw(s); $('#main').focus(); }); });
$('#signOut').addEventListener('click', (e) => run(e.target, null, async () => { await api('POST', 'logout', {}); models = null; show('in'); $('#password').focus(); }));
$('#keyForm').addEventListener('submit', (e) => { e.preventDefault(); const f = $('#key'), v = f.value.trim(); if (!v) return fault(f, 'Paste your key first.');
  run($('#keySave'), f, async () => { const s = await api('POST', 'key', { key: v }); f.value = ''; models = null; draw(s); toast('Key works and is saved'); $('#connect').focus(); }); });
$('#keyReplace').addEventListener('click', () => { draw(S, true); $('#key').focus(); });
$('#keyCancel').addEventListener('click', () => { $('#key').value = ''; clear($('#key')); draw(S); $('#keyReplace').focus(); });
$('#keyRemove').addEventListener('click', (e) => { if (confirm('Remove the NVIDIA key? Rewrite with AI stops until you add one.')) run(e.target, null, async () => { draw(await api('DELETE', 'key', {})); toast('Key removed'); $('#key').focus(); }); });
$('#modelForm').addEventListener('submit', (e) => { e.preventDefault(); run($('#modelSave'), $('#model'), async () => { draw(await api('POST', 'model', { model: $('#model').value })); toast('Model works and is in use'); }); });
$('#limitForm').addEventListener('submit', (e) => { e.preventDefault(); run(e.submitter || $('#limitForm button'), $('#limit'), async () => { draw(await api('POST', 'limit', { limit: Number($('#limit').value) })); toast('Limit saved'); }); });
$('#connect').addEventListener('click', (e) => run(e.target, null, async () => { location.href = (await api('POST', 'devices', { name: deviceName() })).go; }));
$('#copyLink').addEventListener('click', (e) => run(e.target, null, async () => {
  const { go } = await api('POST', 'devices', { name: 'Copied link' });
  try { await navigator.clipboard.writeText(go); toast('Link copied. Open it on the other device, or paste it into Tailor. Use it for one device only.'); }
  catch { prompt('Copy this link', go); }
  draw(await api('GET', 'state'));
}));
$('#devices').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) run(b, null, async () => { draw(await api('DELETE', 'devices', { id: b.dataset.id })); toast('Device removed'); $('#devTitle').scrollIntoView({ block: 'nearest' }); }); });
document.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid')) clear(e.target); });

api('GET', 'state').then(d => draw(d), (e) => { show('in'); if (e.kind !== 'signin') fault($('#password'), e.message); else $('#password').focus(); });
