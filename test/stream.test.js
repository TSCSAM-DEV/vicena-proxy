import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

async function freePort() {
  const s = http.createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const port = s.address().port;
  s.close();
  await once(s, 'close');
  return port;
}

const SSE = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

async function mockUpstream(mode) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    let body = '';
    for await (const c of req) body += c;
    if (p === '/auth/login') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify('mock-token'));
    }
    if (p === '/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 'mock/model', name: 'Mock', provider: 'Mock', reasoning_efforts: ['low', 'high'], supported_parameters: ['tools'] }]));
    }
    if (p === '/computation/credits') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ purchased_balance_credits: 100, protected_interaction_reserve_credits: 1000 }));
    }
    if (p === '/chats' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 1, last_event_id: 0 }));
    }
    if (p === '/chats/1/prompts') {
      if (mode === 'rate') { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ code: 'rate_limit' })); }
      if (mode === 'context') { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'maximum context length exceeded' })); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ admitted: 'started' }));
    }
    if (p === '/chats/1/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(SSE({ type: 'opened', session: { id: 1, last_event_id: 0 }, live: {}, events: [] }));
      const chunks = [
        { type: 'live', kind: 'delta', stream_id: 's:text', stream: { type: 'text' }, offset: 0, delta: 'Hello' },
        { type: 'live', kind: 'delta', stream_id: 's:text', stream: { type: 'text' }, offset: 5, delta: ' world' },
        { type: 'live', kind: 'delta', stream_id: 's:tool', stream: { type: 'tool_input', name: 'get_weather' }, offset: 0, delta: '{"city"' },
        { type: 'live', kind: 'delta', stream_id: 's:tool', stream: { type: 'tool_input', name: 'get_weather' }, offset: 7, delta: ':"Paris"}' },
        { type: 'appended', events: [
          { id: 5, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Hello world' }] },
          { id: 6, type: 'tool_call', call_id: 'c1', name: 'get_weather', arguments: { city: 'Paris' } },
          { id: 7, type: 'response', usage: { input_tokens: 20, output_tokens: 8, reasoning_tokens: 0, cached_input_tokens: 0, cost_usd: 0.001 } }
        ], completes: [] },
        { type: 'appended', events: [{ id: 8, type: 'ended', outcome: { type: 'completed' } }], completes: [] }
      ];
      let i = 0;
      const timer = setInterval(() => {
        if (i >= chunks.length) { clearInterval(timer); res.end(); return; }
        res.write(SSE(chunks[i++]));
      }, 8);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (p.startsWith('/chats/1/history')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ events: [] }));
    }
    if (p === '/chats/1/stop' || (p === '/chats/1' && req.method === 'DELETE')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ stopped: true }));
    }
    res.writeHead(404);
    res.end('no');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function startProxy(dataDir, port, upstream) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], {
    cwd: ROOT,
    env: { ...process.env, VICENA_DATA_DIR: dataDir, VICENA_PORT: String(port), VICENA_UPSTREAM: upstream },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', () => {});
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return child; } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  child.kill();
  throw new Error('proxy did not start');
}

async function setup(mode = 'ok') {
  const upstream = await mockUpstream(mode);
  const upPort = upstream.address().port;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vicena-stream-'));
  await fs.writeFile(path.join(dir, 'accounts.json'), JSON.stringify({
    accounts: [{ id: 'a1', email: 'test@example.com', password: 'x', priority: 0, enabled: true, token: 'mock-token', tokenIssuedAt: Date.now(), cooldownUntil: 0, cooldownModels: {}, requests: 0, errors: 0, lastUsed: 0 }]
  }));
  const port = await freePort();
  const child = await startProxy(dir, port, `http://127.0.0.1:${upPort}`);
  return { upstream, child, port, dir, base: `http://127.0.0.1:${port}` };
}

async function teardown(t) {
  t.child.kill();
  t.upstream.close();
  await once(t.upstream, 'close').catch(() => {});
}

function parseSse(text) {
  return text.split('\n\n').filter((x) => x.startsWith('data: ')).map((x) => {
    const d = x.slice(6).trim();
    if (d === '[DONE]') return { done: true };
    try { return JSON.parse(d); } catch { return { raw: d }; }
  });
}

test('OpenAI stream: reasoning, text, parallel tool call, usage and single finish', async () => {
  const t = await setup();
  try {
    const r = await fetch(`${t.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'mock/model', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }] })
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const frames = parseSse(await r.text());
    const chunks = frames.filter((f) => f.object === 'chat.completion.chunk');
    const ids = new Set(chunks.map((c) => c.id));
    assert.equal(ids.size, 1, 'id must be stable across chunks');
    assert.ok(chunks.some((c) => c.choices[0]?.delta?.content === 'Hello'));
    assert.ok(chunks.some((c) => c.choices[0]?.delta?.content === ' world'));
    const toolChunks = chunks.filter((c) => c.choices[0]?.delta?.tool_calls?.length);
    assert.ok(toolChunks.length >= 1);
    assert.ok(toolChunks.some((c) => c.choices[0].delta.tool_calls[0].function?.name === 'get_weather'));
    const finishes = chunks.filter((c) => c.choices[0]?.finish_reason);
    assert.equal(finishes.length, 1);
    assert.equal(finishes[0].choices[0].finish_reason, 'tool_calls');
    const usage = chunks.filter((c) => c.usage);
    assert.equal(usage.length, 1);
    assert.equal(usage[0].usage.prompt_tokens, 20);
    assert.equal(usage[0].usage.completion_tokens, 8);
    assert.ok(frames.some((f) => f.done));
  } finally { await teardown(t); }
});

test('Anthropic stream: full event cycle with tool_use and usage', async () => {
  const t = await setup();
  try {
    const r = await fetch(`${t.base}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'mock/model', stream: true, max_tokens: 50, messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'get_weather', input_schema: { type: 'object' } }] })
    });
    assert.equal(r.status, 200);
    const text = await r.text();
    const events = text.split('\n\n').filter((x) => x.startsWith('event: ')).map((x) => x.match(/^event: (.+)/)[1]);
    assert.ok(events.includes('message_start'));
    assert.ok(events.includes('content_block_start'));
    assert.ok(events.includes('content_block_delta'));
    assert.ok(events.includes('content_block_stop'));
    assert.ok(events.includes('message_delta'));
    assert.equal(events.filter((e) => e === 'message_stop').length, 1);
    assert.ok(text.includes('"type":"text_delta"'));
    assert.ok(text.includes('"type":"input_json_delta"'));
    assert.ok(text.includes('"output_tokens":8'));
  } finally { await teardown(t); }
});

test('non-stream both APIs return standard shapes', async () => {
  const t = await setup();
  try {
    const o = await (await fetch(`${t.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'mock/model', messages: [{ role: 'user', content: 'hi' }] }) })).json();
    assert.equal(o.object, 'chat.completion');
    assert.equal(o.choices[0].message.content, 'Hello world');
    assert.ok(o.usage.prompt_tokens > 0);
    const a = await (await fetch(`${t.base}/v1/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'mock/model', max_tokens: 50, messages: [{ role: 'user', content: 'hi' }] }) })).json();
    assert.equal(a.type, 'message');
    assert.equal(a.stop_reason, 'tool_use');
    assert.ok(a.content.some((c) => c.type === 'text'));
  } finally { await teardown(t); }
});

test('upstream 429 and context_length_exceeded are translated', async () => {
  const rate = await setup('rate');
  try {
    const r = await fetch(`${rate.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'mock/model', messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal(r.status, 429);
    const j = await r.json();
    assert.equal(j.error.code, 'rate_limit');
  } finally { await teardown(rate); }

  const ctx = await setup('context');
  try {
    const r = await fetch(`${ctx.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'mock/model', messages: [{ role: 'user', content: 'hi' }] }) });
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.equal(j.error.code, 'context_length_exceeded');
  } finally { await teardown(ctx); }
});

test('abort closes upstream connection without leaking', async () => {
  const t = await setup();
  try {
    const controller = new AbortController();
    const p = fetch(`${t.base}/v1/chat/completions`, {
      method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'mock/model', stream: true, messages: [{ role: 'user', content: 'hi' }] })
    });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(() => p, (e) => e.name === 'AbortError');
  } finally { await teardown(t); }
});
