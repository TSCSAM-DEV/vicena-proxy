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

async function startProxy(dataDir, port) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], {
    cwd: ROOT,
    env: { ...process.env, VICENA_DATA_DIR: dataDir, VICENA_PORT: String(port), VICENA_UPSTREAM: 'http://127.0.0.1:1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', () => {});
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error('proxy did not start');
}

test('endpoints, auth tokens and panel are reachable', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vicena-test-'));
  const port = await freePort();
  const child = await startProxy(dir, port);
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(health.version, '1.0.0');

    const models = await (await fetch(`${base}/v1/models`)).json();
    assert.equal(models.object, 'list');

    const state = await (await fetch(`${base}/panel/api/state`)).json();
    assert.equal(state.version, '1.0.0');
    assert.equal(state.tokens.length, 1);
    const key = state.tokens[0].key;
    assert.ok(key);

    const created = await (await fetch(`${base}/panel/api/tokens`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'test-harness' }) })).json();
    assert.equal(created.name, 'test-harness');

    const rotated = await (await fetch(`${base}/panel/api/tokens/${created.id}/rotate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.notEqual(rotated.key, created.key);

    const disabled = await (await fetch(`${base}/panel/api/tokens/${created.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) })).json();
    assert.equal(disabled.enabled, false);

    const listed = await (await fetch(`${base}/panel/api/state`)).json();
    assert.equal(listed.tokens.length, 2);

    const addAcc = await (await fetch(`${base}/panel/api/accounts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.c', password: 'x' }) })).json();
    assert.equal(addAcc.email, 'a@b.c');
    assert.equal(addAcc.password, '••••••••');

    for (const p of ['/', '/accounts', '/tokens', '/models', '/docs']) {
      const r = await fetch(`${base}/${p === '/' ? '' : '#' + p}`);
      assert.equal(r.status, 200);
    }
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes('Vicena Bridge'));

    const count = await (await fetch(`${base}/v1/messages/count_tokens`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hello world' }] }) })).json();
    assert.ok(count.input_tokens > 0);

    const options = await fetch(`${base}/v1/chat/completions`, { method: 'OPTIONS' });
    assert.equal(options.status, 204);
    assert.ok(options.headers.get('access-control-allow-origin'));
  } finally {
    child.kill();
  }
});

test('proxy token enforced when loopbackAuth enabled', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vicena-test-'));
  const port = await freePort();
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ loopbackAuth: true }));
  const child = await startProxy(dir, port);
  const base = `http://127.0.0.1:${port}`;
  try {
    const bad = await fetch(`${base}/v1/models`, { headers: { Authorization: 'Bearer wrong-key' } });
    assert.equal(bad.status, 401);
    const state = await (await fetch(`${base}/panel/api/state`)).json();
    const good = await fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${state.tokens[0].key}` } });
    assert.equal(good.status, 200);
  } finally {
    child.kill();
  }
});
