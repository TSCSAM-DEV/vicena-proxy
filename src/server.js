import http from 'node:http';
import { URL } from 'node:url';
import { loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { EventBus } from './core/event-bus.js';
import { ApiError, errorBody, errors } from './core/errors.js';
import { keepAlive } from './core/util.js';
import { VicenaClient } from './upstream/vicena.js';
import { AccountManager } from './upstream/account-manager.js';
import { TokenManager } from './upstream/token-manager.js';
import { VicenaBridge } from './upstream/bridge.js';
import { normalizeRequest } from './adapters/inbound/normalize.js';
import { annotateModels } from './upstream/plan-gate.js';
import { openaiNonStream, OpenAIStreamEncoder } from './adapters/outbound/openai.js';
import { anthropicNonStream, AnthropicStreamEncoder } from './adapters/outbound/anthropic.js';
import { responsesNonStream, ResponsesStreamEncoder } from './adapters/outbound/responses.js';
import { handlePanel } from './panel/api.js';

async function readBody(req, limitBytes) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw errors.badRequest('Request body too large', 'payload_too_large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw errors.badRequest('Invalid JSON body', 'invalid_json'); }
}

function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...headers
  });
  res.end(data);
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, X-API-Key, Content-Type, Accept,anthropic-version,anthropic-beta,OpenAI-Beta');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function extractKey(req) {
  const auth = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const x = req.headers['x-api-key'];
  if (x) return String(x).trim();
  return null;
}

function flatModels(models) {
  return models.map((m) => ({
    id: m.id,
    object: 'model',
    created: Math.floor(Date.now() / 1000) - 3600,
    owned_by: m.provider || 'vicena',
    name: m.name,
    description: m.description || '',
    reasoning_efforts: m.reasoning_efforts || [],
    supported_parameters: m.supported_parameters || [],
    pricing: m.pricing || null,
    plan: m.plan ?? null,
    context_length: m.context_length ?? null,
    allowed: m.allowed !== false,
    capabilities: {
      tools: (m.supported_parameters || []).includes('tools'),
      thinking: (m.reasoning_efforts || []).length > 0,
      vision: true,
      response_format: (m.supported_parameters || []).includes('response_format')
    }
  }));
}

async function main() {
  const config = await loadConfig();
  const log = createLogger(config.logLevel);
  const bus = new EventBus();
  const client = new VicenaClient({ baseUrl: config.upstream, timeoutMs: config.requestTimeoutMs, logger: log });
  const accounts = new AccountManager(config, client, log, bus);
  const tokens = await new TokenManager(config, log).init();
  await accounts.init();
  const bridge = new VicenaBridge({ accounts, client, config, logger: log, bus });

  async function bootRefresh() {
    await accounts.refreshModels().catch((e) => log.warn('initial model refresh failed', e.message));
    await accounts.refreshAllAccounts().catch((e) => log.warn('initial account refresh failed', e.message));
  }
  bootRefresh();

  const refreshTimer = setInterval(() => {
    log.debug('periodic account refresh');
    accounts.refreshAllAccounts().catch((e) => log.warn('periodic account refresh failed', e.message));
  }, Math.max(60000, Number(config.accountRefreshMs) || 300000));
  refreshTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    cors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    try {
      if (pathname === '/health' && req.method === 'GET') {
        const ready = accounts.candidates().length;
        return sendJson(res, 200, {
          status: accounts.accounts.length === 0 || ready > 0 ? 'ok' : 'degraded',
          version: '1.0.0',
          uptime: Math.floor((Date.now() - bridge.startedAt) / 1000),
          accounts: { total: accounts.accounts.length, ready },
          upstream: config.upstream,
          models: accounts.models.length,
          stats: accounts.stats
        });
      }

      if (pathname.startsWith('/panel/') || pathname === '/panel' || pathname === '/favicon.ico' || pathname === '/' || pathname.startsWith('/assets/')) {
        return handlePanel(req, res, { pathname, url, config, accounts, tokens, bus, log, readBody, sendJson });
      }

      const isApi = pathname.startsWith('/v1/');
      if (!isApi) return sendJson(res, 404, { error: { message: 'Not found', type: 'invalid_request_error', code: 'not_found' } });

      const key = extractKey(req);
      let tokenRecord = null;
      if (config.loopbackAuth || (key && !isLoopback(req))) {
        tokenRecord = tokens.getByKey(key);
        if (!tokenRecord) throw errors.unauthorized();
      } else if (key) {
        tokenRecord = tokens.getByKey(key);
      }

      if (pathname === '/v1/models' && req.method === 'GET') {
        if (!accounts.models.length) await accounts.refreshModels();
        const acc = accounts.accounts.find((a) => a.enabled) || null;
        const user = acc?.user || { tier: acc?.tier, plan: acc?.plan };
        return sendJson(res, 200, { object: 'list', data: flatModels(annotateModels(accounts.models, user)) });
      }

      const endpoints = {
        '/v1/chat/completions': 'openai',
        '/v1/messages': 'anthropic',
        '/v1/messages/count_tokens': 'count_tokens',
        '/v1/responses': 'responses'
      };
      const api = endpoints[pathname];
      if (!api || req.method !== 'POST') {
        return sendJson(res, 404, { error: { message: 'Unknown endpoint', type: 'invalid_request_error', code: 'not_found' } });
      }

      const body = await readBody(req, config.bodyLimitMb * 1024 * 1024);
      if (api === 'count_tokens') {
        const inputTokens = (body.messages ?? []).reduce((n, m) => n + Math.ceil(JSON.stringify(m?.content ?? '').length / 4), 0);
        return sendJson(res, 200, { input_tokens: inputTokens });
      }

      const reqNorm = normalizeRequest(api, body);
      if (!reqNorm.model) throw errors.badRequest('model is required', 'missing_model');
      if (tokenRecord) {
        const check = tokens.validate(tokenRecord, reqNorm.model);
        if (!check.ok) throw new ApiError(check.status, check.code, check.message);
      }

      const controller = new AbortController();
      req.on('close', () => controller.abort());
      res.on('close', () => controller.abort());

      if (reqNorm.stream) {
        return streamResponse(req, res, api, reqNorm, controller, bridge, config, tokens, tokenRecord);
      }

      const result = await bridge.run(reqNorm, () => {}, controller.signal);
      const out = api === 'anthropic' ? anthropicNonStream(reqNorm, result)
        : api === 'responses' ? responsesNonStream(reqNorm, result)
        : openaiNonStream(reqNorm, result);
      tokens.record(tokenRecord, result.usage?.prompt_tokens, result.usage?.completion_tokens);
      return sendJson(res, 200, out);
    } catch (err) {
      const { status, body: errBody } = errorBody(err);
      const extra = err.extra?.retryAfter ? { 'Retry-After': String(err.extra.retryAfter) } : {};
      if (!res.headersSent) return sendJson(res, status, errBody, extra);
      try { res.end(); } catch {}
    }
  });

  server.requestTimeout = config.requestTimeoutMs;
  server.headersTimeout = config.requestTimeoutMs + 10000;
  server.listen(config.port, config.host, () => {
    log.info(`Vicena Bridge v1.0.0 listening on http://${config.host}:${config.port}`);
    log.info(`data dir: ${config.dataDir}`);
  });

  const shutdown = () => {
    log.info('shutting down');
    clearInterval(refreshTimer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function isLoopback(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

async function streamResponse(req, res, api, reqNorm, controller, bridge, config, tokens, tokenRecord) {
  res.writeHead(200, {
    'Content-Type': api === 'anthropic' ? 'text/event-stream; charset=utf-8' : 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Transfer-Encoding': 'chunked'
  });

  if (api === 'anthropic') res.write(': event-stream\n\n');

  const encoder = api === 'anthropic' ? new AnthropicStreamEncoder(reqNorm)
    : api === 'responses' ? new ResponsesStreamEncoder(reqNorm)
    : new OpenAIStreamEncoder(reqNorm, config.reasoningFormat);

  let headerSent = false;
  const heartbeat = setInterval(() => {
    if (!res.destroyed) res.write(keepAlive);
  }, config.heartbeatMs);
  heartbeat.unref?.();

  const emit = (ev) => {
    if (res.destroyed) return;
    if (ev.type === 'role') return;
    if (!headerSent && api === 'openai') {
      headerSent = true;
      const frames = encoder.encode({ type: 'role' });
      if (frames) for (const f of [].concat(frames)) res.write(`data: ${JSON.stringify(f)}\n\n`);
    }
    const frames = encoder.encode(ev);
    if (!frames) return;
    for (const f of [].concat(frames)) {
      if (api === 'anthropic') {
        res.write(`event: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`);
      } else {
        if (f.type === 'error') {
          res.write(`event: error\ndata: ${JSON.stringify(f)}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify(f)}\n\n`);
        }
      }
    }
  };

  try {
    const result = await bridge.run(reqNorm, emit, controller.signal);
    if (api === 'openai' && !res.writableEnded) res.write('data: [DONE]\n\n');
    tokens.record(tokenRecord, result.usage?.prompt_tokens, result.usage?.completion_tokens);
  } catch (err) {
    if (res.destroyed) return;
    const { body: errBody } = errorBody(err);
    const payload = { error: errBody.error };
    if (api === 'anthropic') {
      res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: payload.error })}\n\n`);
    } else {
      res.write(`event: error\ndata: ${JSON.stringify(payload)}\n\n`);
    }
    if (api === 'openai') res.write('data: [DONE]\n\n');
  } finally {
    clearInterval(heartbeat);
    try { res.end(); } catch {}
  }
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
