const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = null;
let route = location.hash.slice(2) || 'overview';
let chosenModel = '';
let chosenToken = '';
let docsTab = 'zcode';

async function api(path, opts = {}) {
  const r = await fetch(`/panel/api${path}`, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
  return data;
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch { toast('Copy failed'); }
}

function modal(title, html) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-mask" onclick="if(event.target===this)this.remove()"><div class="modal"><h3>${esc(title)}</h3>${html}<div class="row" style="margin-top:16px;justify-content:flex-end"><button class="ghost" onclick="this.closest('.modal-mask').remove()">Close</button></div></div></div>`;
}

function statusPill(acc) {
  const now = Date.now();
  if (!acc.enabled) return '<span class="pill bad">Disabled</span>';
  if (acc.cooldownUntil > now) return `<span class="pill warn">Cooldown ${new Date(acc.cooldownUntil).toLocaleTimeString()}</span>`;
  if (!acc.tokenIssuedAt) return '<span class="pill warn">No token</span>';
  return '<span class="pill">Active</span>';
}

function creditBar(acc) {
  const c = acc.credits;
  if (!c) return '<span class="muted small">unknown</span>';
  const reserve = c.protected_interaction_reserve_credits || 0;
  const used = c.purchased_credit_debt || 0;
  const pct = reserve > 0 ? Math.max(0, Math.min(100, Math.round((1 - used / reserve) * 100))) : 100;
  return `<div class="small">${pct}% left · ${(c.rowan_credit_eur ?? 0).toFixed(4)} €</div><div class="bar"><i style="width:${pct}%"></i></div>`;
}

async function refresh() {
  state = await api('/state');
  const usable = state.models.filter((m) => modelAllowed(m));
  if (!chosenModel || !usable.some((m) => m.id === chosenModel)) chosenModel = usable[0]?.id || state.models[0]?.id || '';
  if (!chosenToken) chosenToken = state.tokens[0]?.id || '';
  render();
}

function render() {
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === route));
  const main = $('#main');
  if (route === 'overview') main.innerHTML = overview();
  else if (route === 'accounts') main.innerHTML = accountsPage();
  else if (route === 'tokens') main.innerHTML = tokensPage();
  else if (route === 'models') main.innerHTML = modelsPage();
  else if (route === 'docs') main.innerHTML = docsPage();
  bind();
}

function overview() {
  const s = state;
  const ready = s.accountDetails.filter((a) => a.enabled && !(a.cooldownUntil > Date.now())).length;
  const ordered = [...s.accountDetails].sort((a, b) => a.priority - b.priority);
  const key = s.tokens.find((t) => t.id === chosenToken) || s.tokens[0];
  const base = `${location.protocol}//${location.host}`;
  return `<h1>Overview</h1><p class="sub">Local bridge status and quick connection</p>
  <div class="grid g4">
    <div class="card kpi"><div class="label">Proxy</div><div class="value"><span class="pill">${ready ? 'Ready' : 'Degraded'}</span></div><div class="hint">v${s.version} · uptime ${Math.floor(s.uptime / 60)} min</div></div>
    <div class="card kpi"><div class="label">Accounts</div><div class="value">${ready}/${s.accounts.length}</div><div class="hint">ready / total</div></div>
    <div class="card kpi"><div class="label">Models</div><div class="value">${s.models.length}</div><div class="hint">live from Vicena</div></div>
    <div class="card kpi"><div class="label">Requests</div><div class="value">${s.stats.requests}</div><div class="hint">${s.stats.inputTokens} in · ${s.stats.outputTokens} out</div></div>
  </div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h2>Quick Connect</h2>
      <label>OpenAI Base URL</label><div class="row"><code id="base-url">${esc(base + '/v1')}</code><button class="sm ghost" data-copy="base-url">Copy</button></div>
      <label style="margin-top:12px">Anthropic Base URL</label><div class="row"><code id="base-url-a">${esc(base)}</code><button class="sm ghost" data-copy="base-url-a">Copy</button></div>
      <label style="margin-top:12px">Active key</label><div class="row"><code id="active-key">${key ? esc(key.key) : 'none'}</code><button class="sm ghost" data-copy="active-key">Copy</button></div>
      <div class="row" style="margin-top:16px"><button id="test-live">Test Live</button><span id="test-result" class="muted small"></span></div>
    </div>
    <div class="card"><h2>Failover order</h2>
      ${ordered.length ? ordered.map((a, i) => `<div class="row" style="justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--border)"><span>${i + 1}. ${esc(a.email)}</span>${statusPill(a)}</div>`).join('') : '<p class="muted">No accounts yet. Add one in Accounts.</p>'}
      <div class="row" style="margin-top:14px"><button class="ghost" id="refresh-credits">Refresh credits</button></div>
    </div>
  </div>`;
}

function accountsPage() {
  const details = state.accountDetails;
  const rows = details.map((a) => `<tr>
    <td>${a.priority}</td><td>${esc(a.email)}<div class="small muted">${a.plan ? esc(a.plan) : '—'} / ${a.tier ? esc(a.tier) : '—'}</div></td><td>${statusPill(a)}</td>
    <td style="min-width:120px">${creditBar(a)}${a.usage?.five_hour ? `<div class="small muted">5h ${Math.round(a.usage.five_hour.used_fraction * 100)}%</div>` : ''}</td>
    <td class="small">${Object.keys(a.cooldownModels).length ? esc(Object.keys(a.cooldownModels).join(', ')) : '—'}<br>${a.cooldownUntil > Date.now() ? esc(new Date(a.cooldownUntil).toLocaleString()) : ''}</td>
    <td class="small">${a.tokenIssuedAt ? esc(new Date(a.tokenExpiresAt).toLocaleDateString()) : '—'}</td>
    <td>${a.requests}</td>
    <td class="row" style="gap:4px">
      <button class="sm ghost" data-act="primary" data-id="${a.id}">Primary</button>
      <button class="sm ghost" data-act="up" data-id="${a.id}" title="Move up">↑</button>
      <button class="sm ghost" data-act="down" data-id="${a.id}" title="Move down">↓</button>
      <button class="sm ghost" data-act="refresh" data-id="${a.id}">Refresh</button>
      <button class="sm ghost" data-act="toggle" data-id="${a.id}">${a.enabled ? 'Disable' : 'Enable'}</button>
      <button class="sm danger" data-act="remove" data-id="${a.id}">Remove</button>
    </td></tr>`).join('');
  return `<h1>Accounts</h1><p class="sub">Manage Vicena accounts, priorities, credits and cooldowns</p>
  <div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${details.length} accounts</h2><button id="add-account">+ Add Account</button></div></div>
  <div class="card" style="margin-top:16px;overflow:auto"><table><thead><tr><th>#</th><th>Account</th><th>Status</th><th>Credits</th><th>Depleted models · back at</th><th>Token exp</th><th>Reqs</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function tokensPage() {
  const rows = state.tokens.map((t) => `<tr>
    <td>${esc(t.name)}</td><td><code>${esc(t.key)}</code></td>
    <td>${t.enabled ? '<span class="pill">Active</span>' : '<span class="pill bad">Disabled</span>'}</td>
    <td class="small">${t.requests}<br>${t.inputTokens}/${t.outputTokens}</td>
    <td class="small">${t.lastUsed ? esc(new Date(t.lastUsed).toLocaleString()) : 'never'}</td>
    <td class="row" style="gap:4px">
      <button class="sm ghost" data-act="rotate" data-id="${t.id}">Rotate</button>
      <button class="sm ghost" data-act="toggle-token" data-id="${t.id}">${t.enabled ? 'Disable' : 'Enable'}</button>
      <button class="sm danger" data-act="remove-token" data-id="${t.id}">Delete</button>
    </td></tr>`).join('');
  return `<h1>API Tokens</h1><p class="sub">Keys your harnesses use to authenticate to this proxy</p>
  <div class="card"><h2>Create token</h2><div class="row"><input id="new-token-name" placeholder="Token name" style="max-width:240px"><button id="create-token">Create</button></div>
  <div class="row" style="margin-top:12px"><label class="row" style="gap:6px"><input type="checkbox" id="loopback-auth" style="width:auto" ${state.config.loopbackAuth ? 'checked' : ''}> Require key on localhost</label></div></div>
  <div class="card" style="margin-top:16px;overflow:auto"><table><thead><tr><th>Name</th><th>Key</th><th>Status</th><th>Usage</th><th>Last used</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function modelAllowed(m) {
  if (m.allowed === false) return false;
  const acc = state.accountDetails.find((a) => a.enabled);
  const isCodex = String(m.id || '').startsWith('codex/') || String(m.provider || '').toLowerCase() === 'codex';
  if (isCodex) return String(acc?.plan || 'free') !== 'free';
  if (!m.plan) return true;
  const rank = { free: 0, plus: 1, ultra: 2, max: 3 };
  const tier = acc?.tier || acc?.plan || 'free';
  return (rank[String(tier).toLowerCase()] ?? 0) >= (rank[String(m.plan).toLowerCase()] ?? 0);
}

function modelsPage() {
  const q = (window.__modelQuery || '').toLowerCase();
  const filter = window.__modelFilter || 'all';
  let list = state.models.filter((m) => !q || `${m.id} ${m.name} ${m.provider}`.toLowerCase().includes(q));
  if (filter === 'available') list = list.filter((m) => modelAllowed(m));
  else if (filter === 'locked') list = list.filter((m) => !modelAllowed(m));
  else if (filter === 'thinking') list = list.filter((m) => (m.reasoning_efforts || []).length);
  else if (filter === 'tools') list = list.filter((m) => (m.supported_parameters || []).includes('tools'));
  const rows = list.map((m) => {
    const ok = modelAllowed(m);
    return `<tr style="${ok ? '' : 'opacity:.55'}">
    <td><code>${esc(m.id)}</code><button class="copy" data-copy-text="${esc(m.id)}"> copy</button></td>
    <td>${esc(m.name)}</td><td>${esc(m.provider)}</td>
    <td class="small">${m.capabilities?.tools ? '✓ ' : ''}${m.capabilities?.thinking ? '◉ ' : ''}${m.capabilities?.vision ? '👁' : ''}</td>
    <td class="small">${esc((m.reasoning_efforts || []).join(', '))}</td>
    <td class="small">${ok ? '<span class="pill">Available</span>' : `<span class="pill warn">${esc(m.plan || 'locked')}</span>`}</td>
    <td class="small"><button class="sm ghost" data-raw="${esc(m.id)}">Raw JSON</button></td></tr>`;
  }).join('');
  const tabs = [['all', 'All'], ['available', 'Available'], ['locked', 'Locked'], ['thinking', 'Thinking'], ['tools', 'Tools']];
  return `<h1>Models</h1><p class="sub">Live catalogue from Vicena — locked models require a higher plan</p>
  <div class="card"><div class="row"><input id="model-search" placeholder="Search models…" value="${esc(window.__modelQuery || '')}" style="max-width:320px"><button id="refresh-models">Refresh</button></div>
  <div class="tabs" style="margin-bottom:0">${tabs.map(([k, v]) => `<button class="${filter === k ? 'on' : ''}" data-modelfilter="${k}">${v}</button>`).join('')}</div></div>
  <div class="card" style="margin-top:16px;overflow:auto"><table><thead><tr><th>Model ID</th><th>Name</th><th>Provider</th><th>Capabilities</th><th>Reasoning</th><th>Access</th><th>Details</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function docsPage() {
  const token = state.tokens.find((t) => t.id === chosenToken) || state.tokens[0];
  const key = token?.key || '<YOUR_KEY>';
  const usable = state.models.filter((m) => modelAllowed(m));
  const model = (chosenModel && usable.some((m) => m.id === chosenModel)) ? chosenModel : (usable[0]?.id || 'openai/gpt-6.3-astra');
  const base = `${location.protocol}//${location.host}`;
  const tabs = ['zcode', 'claude', 'cursor', 'opencode', 'webui', 'curl'];
  const tabHtml = tabs.map((t) => `<button class="${docsTab === t ? 'on' : ''}" data-doctab="${t}">${({ zcode: 'ZCode', claude: 'Claude Code', cursor: 'Cursor / Cline / Roo', opencode: 'OpenCode / Aider', webui: 'Open WebUI', curl: 'cURL / Env' })[t]}</button>`).join('');
  const snippets = {
    zcode: `Set the environment variables below, then start ZCode.\n\nOPENAI_BASE_URL=${base}/v1\nOPENAI_API_KEY=${key}\nOPENAI_MODEL=${model}`,
    claude: `ANTHROPIC_BASE_URL=${base}\nANTHROPIC_API_KEY=${key}\nANTHROPIC_MODEL=${model}\n\nclaude`,
    cursor: `OpenAI compatible endpoint:\n\nAPI Base URL: ${base}/v1\nAPI Key: ${key}\nModel: ${model}`,
    opencode: `export OPENAI_BASE_URL=${base}/v1\nexport OPENAI_API_KEY=${key}\n# then: opencode`,
    webui: `Settings → Connections → OpenAI API:\n\nAPI Base URL: ${base}/v1\nAPI Key: ${key}\nModel ID: ${model}`,
    curl: `curl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"hello"}]}'`
  };
  return `<h1>Connect</h1><p class="sub">Pick a model and token, then copy the snippet for your harness</p>
  <div class="card"><div class="grid g2">
    <div><label>Model</label><select id="doc-model">${usable.map((m) => `<option value="${esc(m.id)}" ${m.id === model ? 'selected' : ''}>${esc(m.name)} — ${esc(m.id)}</option>`).join('')}</select></div>
    <div><label>Proxy token</label><select id="doc-token">${state.tokens.map((t) => `<option value="${esc(t.id)}" ${t.id === token?.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>
  </div></div>
  <div class="card" style="margin-top:16px"><div class="tabs">${tabHtml}</div><div class="row" style="justify-content:space-between"><h2 style="margin:0">${docsTab}</h2><button class="sm" id="copy-snippet">Copy</button></div><pre id="snippet">${esc(snippets[docsTab])}</pre></div>
  <div class="card" style="margin-top:16px"><h2>Endpoints</h2><table><thead><tr><th>Method</th><th>Path</th><th>Format</th></tr></thead><tbody>
  <tr><td>POST</td><td><code>/v1/chat/completions</code></td><td>OpenAI · stream + non-stream</td></tr>
  <tr><td>POST</td><td><code>/v1/messages</code></td><td>Anthropic · full event cycle</td></tr>
  <tr><td>POST</td><td><code>/v1/messages/count_tokens</code></td><td>Anthropic token counting</td></tr>
  <tr><td>POST</td><td><code>/v1/responses</code></td><td>OpenAI Responses API</td></tr>
  <tr><td>GET</td><td><code>/v1/models</code></td><td>Model catalogue</td></tr>
  <tr><td>GET</td><td><code>/health</code></td><td>Health and stats</td></tr>
  </tbody></table></div>`;
}

function bind() {
  $$('[data-copy]').forEach((b) => b.onclick = () => copy($(`#${b.dataset.copy}`)?.textContent || ''));
  $$('[data-copy-text]').forEach((b) => b.onclick = () => copy(b.dataset.copyText));
  $$('[data-nav]').forEach((a) => a.onclick = () => { route = a.dataset.nav; render(); });

  $('#test-live')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    $('#test-result').textContent = 'Testing…';
    try {
      const r = await api('/test', { method: 'POST', body: { api: 'openai', model: chosenModel } });
      $('#test-result').textContent = `${r.status} · ${r.latencyMs} ms · ${r.body.slice(0, 80)}`;
    } catch (err) { $('#test-result').textContent = `Error: ${err.message}`; }
    e.target.disabled = false;
  });

  $('#refresh-credits')?.addEventListener('click', async () => { await api('/credits/refresh', { method: 'POST', body: {} }); await refresh(); toast('Credits refreshed'); });

  $('#add-account')?.addEventListener('click', () => {
    modal('Add account', `<label>Email</label><input id="acc-email" type="email" placeholder="you@example.com"><label style="margin-top:10px">Password</label><input id="acc-pass" type="password"><div class="row" style="margin-top:14px"><button id="acc-save">Add</button></div>`);
    $('#acc-save').onclick = async () => {
      try {
        await api('/accounts', { method: 'POST', body: { email: $('#acc-email').value, password: $('#acc-pass').value } });
        $('#modal-root').innerHTML = '';
        await refresh(); toast('Account added');
      } catch (err) { toast(err.message); }
    };
  });

  $$('[data-act]').forEach((b) => b.onclick = async () => {
    const { act, id } = b.dataset;
    if (act === 'remove' && !confirm('Remove this account?')) return;
    if (act === 'remove-token' && !confirm('Delete this token?')) return;
    try {
      if (act === 'remove') await api(`/accounts/${id}`, { method: 'DELETE' });
      else if (act === 'primary') await api(`/accounts/${id}/primary`, { method: 'POST', body: {} });
      else if (act === 'up' || act === 'down') await api(`/accounts/${id}/move`, { method: 'POST', body: { direction: act } });
      else if (act === 'refresh') await api(`/accounts/${id}/refresh`, { method: 'POST', body: {} });
      else if (act === 'toggle') {
        const a = state.accountDetails.find((x) => x.id === id);
        await api(`/accounts/${id}`, { method: 'PATCH', body: { enabled: !a.enabled } });
      } else if (act === 'remove-token') await api(`/tokens/${id}`, { method: 'DELETE' });
      else if (act === 'rotate') {
        const r = await api(`/tokens/${id}/rotate`, { method: 'POST', body: {} });
        modal('Rotated key', `<p>New key (shown once):</p><pre>${esc(r.key)}</pre>`);
      } else if (act === 'toggle-token') {
        const t = state.tokens.find((x) => x.id === id);
        await api(`/tokens/${id}`, { method: 'PATCH', body: { enabled: !t.enabled } });
      }
      await refresh();
    } catch (err) { toast(err.message); }
  });

  $('#create-token')?.addEventListener('click', async () => {
    try {
      const r = await api('/tokens', { method: 'POST', body: { name: $('#new-token-name').value || 'token' } });
      modal('Token created', `<p>Key for <b>${esc(r.name)}</b> — shown once:</p><pre>${esc(r.key)}</pre>`);
      await refresh();
    } catch (err) { toast(err.message); }
  });

  $('#loopback-auth')?.addEventListener('change', async (e) => {
    await api('/config', { method: 'PATCH', body: { loopbackAuth: e.target.checked } });
    toast('Config saved');
  });

  $('#model-search')?.addEventListener('input', (e) => { window.__modelQuery = e.target.value; render(); $('#model-search').focus(); });
  $$('[data-modelfilter]').forEach((b) => b.onclick = () => { window.__modelFilter = b.dataset.modelfilter; render(); });
  $('#refresh-models')?.addEventListener('click', async () => { await api('/models/refresh', { method: 'POST', body: {} }); await refresh(); toast('Models refreshed'); });
  $$('[data-raw]').forEach((b) => b.onclick = () => {
    const m = state.models.find((x) => x.id === b.dataset.raw);
    modal('Raw model JSON', `<pre>${esc(JSON.stringify(m, null, 2))}</pre>`);
  });

  $('#doc-model')?.addEventListener('change', (e) => { chosenModel = e.target.value; render(); });
  $('#doc-token')?.addEventListener('change', (e) => { chosenToken = e.target.value; render(); });
  $$('[data-doctab]').forEach((b) => b.onclick = () => { docsTab = b.dataset.doctab; render(); });
  $('#copy-snippet')?.addEventListener('click', () => copy($('#snippet').textContent));
}

$('#theme-toggle')?.addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme || 'light';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('vicena-theme', next);
});
function aboutModal() {
  const root = document.getElementById('modal-root');
  root.innerHTML = `<div class="modal-mask" onclick="if(event.target===this)this.remove()">
    <div class="modal about-card">
      <button class="about-close" onclick="this.closest('.modal-mask').remove()" aria-label="Close">×</button>
      <div class="about-head">
        <span class="about-kicker">Vicena Bridge</span>
        <h2 class="about-title">از پروژه‌های ما حمایت کنید</h2>
        <p class="about-text">برای اطلاع از بروزرسانی‌ها، پروژه‌های جدید و مدل‌های رایگان، ما را در کانال‌های زیر دنبال کنید.</p>
      </div>
      <div class="about-channels">
        <a class="about-channel" href="https://t.me/tscsam" target="_blank" rel="noopener">
          <span class="channel-icon tg" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M21.9 4.3 18.7 19c-.2 1-.9 1.2-1.9.8l-5.2-3.8-2.5 2.4c-.3.3-.5.5-1.1.5l.4-5.4L18 6.2c.4-.4-.1-.6-.6-.2L6.9 13.2l-5.2-1.6c-1.1-.4-1.2-1.1.2-1.7L20.4 2.5c.9-.3 1.7.2 1.5 1.8z"/></svg>
          </span>
          <span class="channel-meta"><b>کانال تلگرام</b><small>@tscsam</small></span>
          <span class="channel-go">↗</span>
        </a>
        <a class="about-channel" href="https://youtube.com/@tscsam" target="_blank" rel="noopener">
          <span class="channel-icon yt" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M23 12s0-3.4-.4-5c-.2-.9-1-1.7-1.9-1.9C19.1 4.7 12 4.7 12 4.7s-7.1 0-8.7.4c-.9.2-1.7 1-1.9 1.9C1 8.6 1 12 1 12s0 3.4.4 5c.2.9 1 1.7 1.9 1.9 1.6.4 8.7.4 8.7.4s7.1 0 8.7-.4c.9-.2 1.7-1 1.9-1.9.4-1.6.4-5 .4-5zM9.8 15.5v-7l6 3.5-6 3.5z"/></svg>
          </span>
          <span class="channel-meta"><b>کانال یوتیوب</b><small>@tscsam</small></span>
          <span class="channel-go">↗</span>
        </a>
      </div>
      <p class="about-foot">از اینکه همراه ما هستید سپاسگزاریم</p>
      <p class="about-meta small muted">Vicena Bridge v1.0.0 · Data: ${esc(state?.config.dataDir || '')}</p>
    </div>
  </div>`;
}
$('#about-btn')?.addEventListener('click', aboutModal);

document.documentElement.dataset.theme = localStorage.getItem('vicena-theme') || 'light';
window.addEventListener('hashchange', () => { route = location.hash.slice(2) || 'overview'; render(); });
refresh().catch((e) => { $('#main').innerHTML = `<h1>Error</h1><p>${esc(e.message)}</p>`; });
