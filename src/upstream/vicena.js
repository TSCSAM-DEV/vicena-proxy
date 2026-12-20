import { parseUpstreamError, uid } from '../core/util.js';

export class VicenaClient {
  constructor({ baseUrl, timeoutMs = 600000, logger }) {
    this.baseUrl = String(baseUrl || 'https://vicena.ai/api').replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.log = logger ?? console;
    this._dispatcher = null;
  }

  async setDispatcher(dispatcher) { this._dispatcher = dispatcher; }

  async request(path, { method = 'GET', token, body, signal, headers = {} } = {}) {
    const url = path.startsWith('http') ? path : `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const timer = new AbortController();
    const t = setTimeout(() => timer.abort(), this.timeoutMs);
    const onAbort = () => timer.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(url, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: timer.signal,
        dispatcher: this._dispatcher || undefined
      });
      return res;
    } finally {
      clearTimeout(t);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async json(path, opts = {}) {
    const res = await this.request(path, opts);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) throw parseUpstreamError(res.status, data, res.headers.get('retry-after'));
    return data;
  }

  async login(email, password) {
    return this.json('/auth/login', { method: 'POST', body: { email, password } });
  }

  async models(token) {
    return this.json('/models', { token });
  }

  async credits(token) {
    return this.json('/computation/credits', { token });
  }

  async user(token) {
    return this.json('/users/me', { token });
  }

  async createChat(token) {
    return this.json('/chats', { method: 'POST', token, body: {} });
  }

  async sendPrompt(token, chatId, payload) {
    return this.json(`/chats/${chatId}/prompts`, { method: 'POST', token, body: payload });
  }

  async stop(token, chatId) {
    return this.json(`/chats/${chatId}/stop`, { method: 'POST', token, body: {} });
  }

  async deleteChat(token, chatId) {
    return this.json(`/chats/${chatId}`, { method: 'DELETE', token });
  }

  async events(token, chatId, { after = 0, signal } = {}) {
    const suffix = after > 0 ? `?after=${after}` : '';
    return this.request(`/chats/${chatId}/events${suffix}`, {
      token,
      signal,
      headers: { Accept: 'text/event-stream', 'Cache-Control': 'no-cache' }
    });
  }

  async uploadFile(token, dir, filename, blob) {
    const form = new FormData();
    form.append('file', blob, filename);
    const url = `${this.baseUrl}/computer/files/upload?dir=${encodeURIComponent(dir)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) throw parseUpstreamError(res.status, data, null);
    return data;
  }
}
