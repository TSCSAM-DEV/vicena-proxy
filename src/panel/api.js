import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PANEL_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

export async function handlePanel(req, res, ctx) {
  const { pathname, url, config, accounts, tokens, log, readBody, sendJson } = ctx;

  if (pathname.startsWith('/panel/api/')) {
    try {
      return await panelApi(req, res, pathname, url, ctx);
    } catch (err) {
      log.error('panel api error', err);
      return sendJson(res, err.status || 500, { error: err.message || 'panel error' });
    }
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  const file = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const safe = path.resolve(PANEL_DIR, file);
  if (!safe.startsWith(PANEL_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  try {
    const data = await fs.readFile(safe);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(safe)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    try {
      const data = await fs.readFile(path.join(PANEL_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  }
}

async function panelApi(req, res, pathname, url, ctx) {
  const { accounts, tokens, config, readBody, sendJson, log } = ctx;
  const method = req.method;
  const route = pathname.slice('/panel/api'.length);

  if (route === '/state' && method === 'GET') {
    return sendJson(res, 200, {
      version: '1.0.0',
      config: {
        host: config.host, port: config.port, upstream: config.upstream,
        dataDir: config.dataDir, loopbackAuth: config.loopbackAuth,
        reasoningFormat: config.reasoningFormat, accountStrategy: config.accountStrategy
      },
      accounts: accounts.list(),
      accountDetails: accounts.accounts.map((a) => ({
        id: a.id, email: a.email, priority: a.priority, enabled: a.enabled,
        tokenIssuedAt: a.tokenIssuedAt, tokenExpiresAt: a.tokenIssuedAt ? a.tokenIssuedAt + 7 * 86400000 : 0,
        cooldownUntil: a.cooldownUntil, cooldownModels: a.cooldownModels || {},
        requests: a.requests, errors: a.errors, lastUsed: a.lastUsed, credits: a.credits,
        creditUpdatedAt: a.creditUpdatedAt || 0,
        plan: a.plan ?? null, tier: a.tier ?? null, lastError: a.lastError ?? null,
        usage: a.usage ?? null,
        allowedModels: accounts.allowedModelsFor(a).map((m) => m.id)
      })),
      tokens: tokens.list().map((t, i) => ({ ...t, key: tokens.tokens[i]?.key || null })),
      models: accounts.models,
      stats: accounts.stats,
      uptime: Math.floor(process.uptime())
    });
  }

  if (route === '/accounts' && method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    if (!body.email || !body.password) throw Object.assign(new Error('email and password required'), { status: 400 });
    const created = await accounts.add(body);
    const acc = accounts.get(created.id);
    if (acc) {
      try {
        if (body.plan) acc.plan = body.plan;
        if (body.tier) acc.tier = body.tier;
        await accounts.ensureToken(acc);
        await accounts.refreshCredits(acc);
      } catch (err) {
        log.warn('auto-refresh after add failed', acc.email, err.message);
      }
    }
    return sendJson(res, 200, { ...created, plan: acc?.plan ?? null, tier: acc?.tier ?? null });
  }

  if (route.startsWith('/accounts/')) {
    const parts = route.split('/').filter(Boolean);
    const id = parts[1];
    const action = parts[2];
    if (method === 'DELETE' && !action) {
      await accounts.remove(id);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'primary') {
      return sendJson(res, 200, await accounts.makePrimary(id));
    }
    if (method === 'POST' && action === 'move') {
      const body = await readBody(req, 1024 * 1024);
      return sendJson(res, 200, await accounts.movePriority(id, body.direction));
    }
    if (method === 'POST' && action === 'refresh') {
      const acc = accounts.get(id);
      if (!acc) throw Object.assign(new Error('account not found'), { status: 404 });
      await accounts.refreshToken(acc);
      await accounts.refreshCredits(acc);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'credits') {
      const acc = accounts.get(id);
      if (!acc) throw Object.assign(new Error('account not found'), { status: 404 });
      const data = await accounts.refreshCredits(acc);
      return sendJson(res, 200, { ok: true, credits: data });
    }
    if (method === 'PATCH' && !action) {
      const body = await readBody(req, 1024 * 1024);
      const patch = {};
      for (const k of ['enabled', 'priority', 'email', 'password']) if (body[k] !== undefined) patch[k] = body[k];
      return sendJson(res, 200, await accounts.update(id, patch));
    }
  }

  if (route === '/tokens' && method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    return sendJson(res, 200, await tokens.create(body));
  }

  if (route.startsWith('/tokens/')) {
    const parts = route.split('/').filter(Boolean);
    const id = parts[1];
    const action = parts[2];
    if (method === 'DELETE' && !action) {
      await tokens.remove(id);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'rotate') {
      return sendJson(res, 200, await tokens.rotate(id));
    }
    if (method === 'PATCH' && !action) {
      const body = await readBody(req, 1024 * 1024);
      const patch = {};
      for (const k of ['name', 'enabled', 'rateLimit', 'allowedModels']) if (body[k] !== undefined) patch[k] = body[k];
      return sendJson(res, 200, await tokens.update(id, patch));
    }
  }

  if (route === '/config' && method === 'PATCH') {
    const body = await readBody(req, 1024 * 1024);
    const { atomicWrite } = await import('../core/config.js');
    const file = JSON.parse(await fs.readFile(config.configPath, 'utf8').catch(() => '{}'));
    for (const k of ['loopbackAuth', 'reasoningFormat', 'accountStrategy', 'host', 'port']) {
      if (body[k] !== undefined) {
        file[k] = body[k];
        config[k] = body[k];
      }
    }
    await atomicWrite(config.configPath, file);
    return sendJson(res, 200, { ok: true });
  }

  if (route === '/models/refresh' && method === 'POST') {
    const models = await accounts.refreshModels();
    return sendJson(res, 200, { ok: true, count: models.length });
  }

  if (route === '/credits/refresh' && method === 'POST') {
    const results = [];
    for (const acc of accounts.accounts.filter((a) => a.enabled)) {
      try {
        const data = await accounts.refreshCredits(acc);
        results.push({ id: acc.id, ok: true, credits: data });
      } catch (err) {
        results.push({ id: acc.id, ok: false, error: err.message });
      }
    }
    return sendJson(res, 200, { results });
  }

  if (route === '/test' && method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    const api = body.api || 'openai';
    const model = body.model || accounts.models[0]?.id || 'openai/gpt-6.3-astra';
    const key = tokens.tokens.find((t) => t.enabled)?.key || null;
    const port = config.port;
    const path = api === 'anthropic' ? '/v1/messages' : '/v1/chat/completions';
    const payload = api === 'anthropic'
      ? { model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK' }] }
      : { model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK' }], stream: false };
    const start = Date.now();
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000)
    });
    const text = await r.text();
    return sendJson(res, 200, { status: r.status, latencyMs: Date.now() - start, body: text.slice(0, 2000) });
  }

  throw Object.assign(new Error('panel endpoint not found'), { status: 404 });
}
