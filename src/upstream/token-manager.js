import { atomicWrite, readJson } from '../core/config.js';
import { uid, hashKey } from '../core/util.js';

export class TokenManager {
  constructor(config, logger) {
    this.config = config;
    this.log = logger;
    this.tokens = [];
    this.counters = new Map();
  }

  async init() {
    const saved = await readJson(this.config.tokensPath, null);
    if (saved && Array.isArray(saved.tokens)) {
      this.tokens = saved.tokens;
    } else {
      const key = uid('vp_') + uid();
      this.tokens = [{
        id: uid('tok_'),
        name: 'default',
        key,
        keyHash: hashKey(key),
        enabled: true,
        createdAt: Date.now(),
        lastUsed: 0,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        rateLimit: null,
        allowedModels: null
      }];
      await this.save();
    }
    return this;
  }

  async save() {
    await atomicWrite(this.config.tokensPath, { tokens: this.tokens });
  }

  list() {
    return this.tokens.map((t) => ({
      id: t.id,
      name: t.name,
      key: t.key ? `${t.key.slice(0, 6)}••••••••${t.key.slice(-4)}` : null,
      enabled: t.enabled,
      createdAt: t.createdAt,
      lastUsed: t.lastUsed,
      requests: t.requests,
      inputTokens: t.inputTokens,
      outputTokens: t.outputTokens,
      rateLimit: t.rateLimit,
      allowedModels: t.allowedModels
    }));
  }

  getByKey(key) {
    if (!key) return null;
    return this.tokens.find((t) => t.enabled && (t.key === key || t.keyHash === hashKey(key))) || null;
  }

  async create({ name, rateLimit, allowedModels }) {
    const key = uid('vp_') + uid();
    const token = {
      id: uid('tok_'),
      name: name || `token-${this.tokens.length + 1}`,
      key,
      keyHash: hashKey(key),
      enabled: true,
      createdAt: Date.now(),
      lastUsed: 0,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      rateLimit: rateLimit ?? null,
      allowedModels: allowedModels ?? null
    };
    this.tokens.push(token);
    await this.save();
    return { ...token, key };
  }

  async rotate(id) {
    const t = this.tokens.find((x) => x.id === id);
    if (!t) return null;
    t.key = uid('vp_') + uid();
    t.keyHash = hashKey(t.key);
    await this.save();
    return { ...t, key: t.key };
  }

  async update(id, patch) {
    const t = this.tokens.find((x) => x.id === id);
    if (!t) return null;
    for (const key of ['name', 'enabled', 'rateLimit', 'allowedModels']) {
      if (patch[key] !== undefined) t[key] = patch[key];
    }
    await this.save();
    return this.list().find((x) => x.id === id);
  }

  async remove(id) {
    this.tokens = this.tokens.filter((t) => t.id !== id);
    await this.save();
  }

  validate(token, model) {
    if (!token) return { ok: true };
    if (token.allowedModels?.length && model && !token.allowedModels.includes(model)) {
      return { ok: false, status: 403, code: 'model_not_allowed', message: `Model ${model} is not allowed for this token` };
    }
    if (token.rateLimit?.rpm) {
      const now = Date.now();
      const arr = this.counters.get(token.id) ?? [];
      while (arr.length && arr[0] < now - 60000) arr.shift();
      if (arr.length >= token.rateLimit.rpm) {
        return { ok: false, status: 429, code: 'rate_limit_exceeded', message: 'Token rate limit exceeded' };
      }
      arr.push(now);
      this.counters.set(token.id, arr);
    }
    return { ok: true };
  }

  record(token, inputTokens, outputTokens) {
    if (!token) return;
    const real = this.tokens.find((t) => t.id === token.id);
    if (!real) return;
    real.requests++;
    real.lastUsed = Date.now();
    real.inputTokens += inputTokens || 0;
    real.outputTokens += outputTokens || 0;
    this.save().catch(() => {});
  }
}
