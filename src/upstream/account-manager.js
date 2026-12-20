import { atomicWrite, readJson } from '../core/config.js';
import { uid } from '../core/util.js';
import { filterAllowedModels, modelAllowed } from './plan-gate.js';

export class AccountManager {
  constructor(config, client, logger, bus) {
    this.config = config;
    this.client = client;
    this.log = logger;
    this.bus = bus;
    this.accounts = [];
    this.models = [];
    this.stats = { requests: 0, inputTokens: 0, outputTokens: 0 };
  }

  async init() {
    const saved = await readJson(this.config.accountsPath, null);
    if (saved && Array.isArray(saved.accounts)) {
      this.accounts = saved.accounts;
    } else {
      const email = process.env.VICENA_EMAIL || '';
      const password = process.env.VICENA_PASSWORD || '';
      if (email && password) {
        this.accounts = [{
          id: uid('acc_'),
          email,
          password,
          priority: 0,
          enabled: true,
          token: null,
          tokenIssuedAt: 0,
          cooldownUntil: 0,
          cooldownModels: {},
          requests: 0,
          errors: 0,
          lastUsed: 0,
          credits: null
        }];
      }
    }
    this.stats = await readJson(this.config.statsPath, this.stats);
    this.models = await readJson(this.config.modelsPath, []);
    if (this.accounts.length) await this.save();
  }

  async save() {
    await atomicWrite(this.config.accountsPath, { accounts: this.accounts });
  }

  async saveStats() {
    await atomicWrite(this.config.statsPath, this.stats);
  }

  list() {
    return this.accounts.map((a) => ({ ...a, password: a.password ? '••••••••' : null, token: a.token ? '••••••••' : null }));
  }

  get(id) { return this.accounts.find((a) => a.id === id); }

  async add({ email, password, priority }) {
    const acc = {
      id: uid('acc_'),
      email,
      password,
      priority: Number.isFinite(priority) ? priority : this.accounts.length,
      enabled: true,
      token: null,
      tokenIssuedAt: 0,
      cooldownUntil: 0,
      cooldownModels: {},
      requests: 0,
      errors: 0,
      lastUsed: 0,
      credits: null
    };
    this.accounts.push(acc);
    await this.save();
    return this.list().find((a) => a.id === acc.id);
  }

  async remove(id) {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    await this.save();
  }

  async update(id, patch) {
    const a = this.get(id);
    if (!a) return null;
    Object.assign(a, patch);
    await this.save();
    return this.list().find((x) => x.id === id);
  }

  async makePrimary(id) {
    const a = this.get(id);
    if (!a) return null;
    const min = Math.min(...this.accounts.map((x) => x.priority));
    a.priority = min - 1;
    await this.save();
    return this.list().find((x) => x.id === id);
  }

  async movePriority(id, direction) {
    const a = this.get(id);
    if (!a) return null;
    const sorted = [...this.accounts].sort((x, y) => x.priority - y.priority);
    const idx = sorted.findIndex((x) => x.id === id);
    const other = sorted[idx + (direction === 'up' ? -1 : 1)];
    if (other) {
      const p = a.priority;
      a.priority = other.priority;
      other.priority = p;
    } else {
      a.priority += direction === 'up' ? -1 : 1;
    }
    await this.save();
    return this.list().find((x) => x.id === id);
  }

  async refreshToken(acc) {
    if (!acc.email || !acc.password) throw Object.assign(new Error('Missing credentials'), { status: 400, code: 'missing_credentials' });
    const token = await this.client.login(acc.email, acc.password);
    acc.token = token;
    acc.tokenIssuedAt = Date.now();
    acc.cooldownUntil = 0;
    await this.save();
    return token;
  }

  async ensureToken(acc) {
    if (acc.token) return acc.token;
    return this.refreshToken(acc);
  }

  async invalidate(acc, status, modelId = null, reason = null) {
    acc.errors++;
    acc.lastError = { status, reason, at: Date.now() };
    const now = Date.now();
    if (status === 401) {
      acc.token = null;
      acc.tokenIssuedAt = 0;
      acc.cooldownUntil = 0;
    } else if (status === 429) {
      acc.cooldownUntil = now + 60000;
      if (modelId) acc.cooldownModels[modelId] = now + 60000;
    } else if (status === 402) {
      acc.cooldownUntil = now + 300000;
    } else if (status === 403) {
      if (modelId) acc.cooldownModels[modelId] = now + 600000;
    } else if (reason === 'plan_required' || reason === 'quota' || reason === 'credit') {
      acc.cooldownUntil = now + 300000;
      if (modelId) acc.cooldownModels[modelId] = now + 600000;
    }
    await this.save();
    this.bus?.emit('accounts', this.list());
  }

  candidates(modelId = null) {
    const now = Date.now();
    const strategy = this.config.accountStrategy || 'failover';
    return this.accounts
      .filter((a) => a.enabled)
      .filter((a) => !a.cooldownUntil || a.cooldownUntil <= now)
      .filter((a) => !modelId || !a.cooldownModels?.[modelId] || a.cooldownModels[modelId] <= now)
      .filter((a) => !modelId || this.isModelAllowed(a, modelId))
      .sort((a, b) => strategy === 'primary' ? a.priority - b.priority : (a.priority - b.priority) || (a.errors - b.errors));
  }

  async refreshCredits(acc) {
    try {
      const token = await this.ensureToken(acc);
      const [data, user] = await Promise.all([
        this.client.credits(token).catch(() => null),
        this.client.user(token).catch(() => null)
      ]);
      if (data) acc.credits = data;
      if (user) {
        acc.user = user;
        acc.plan = user.plan;
        acc.tier = user.tier;
        acc.usage = user.usage;
      }
      acc.creditUpdatedAt = Date.now();
      await this.save();
      this.bus?.emit('accounts', this.list());
      return data;
    } catch (err) {
      this.log.warn('credit refresh failed', acc.email, err.message);
      return acc.credits;
    }
  }

  allowedModelsFor(acc) {
    if (!acc) return [];
    return filterAllowedModels(this.models, acc.user || { tier: acc.tier, plan: acc.plan });
  }

  isModelAllowed(acc, modelId) {
    if (!acc) return true;
    const model = this.getModel(modelId);
    if (!model) return true;
    return modelAllowed(model, acc.user || { tier: acc.tier, plan: acc.plan });
  }

  async refreshAllAccounts() {
    const results = [];
    for (const acc of this.accounts.filter((a) => a.enabled)) {
      try {
        await this.ensureToken(acc);
        const data = await this.refreshCredits(acc);
        results.push({ id: acc.id, ok: true, credits: data });
      } catch (err) {
        results.push({ id: acc.id, ok: false, error: err.message });
      }
    }
    return results;
  }

  async refreshModels() {
    const candidates = this.accounts.filter((a) => a.enabled);
    for (const acc of candidates) {
      try {
        const token = await this.ensureToken(acc);
        this.models = await this.client.models(token);
        await atomicWrite(this.config.modelsPath, this.models);
        this.bus?.emit('models', this.models);
        return this.models;
      } catch (err) {
        this.log.warn('model refresh failed', acc.email, err.message);
      }
    }
    return this.models;
  }

  getModel(id) {
    return this.models.find((m) => m.id === id || m.id === String(id).replace(/^openai\//, '')) || null;
  }

  recordUsage(account, inputTokens, outputTokens) {
    if (account) {
      account.requests++;
      account.lastUsed = Date.now();
    }
    this.stats.requests++;
    this.stats.inputTokens += inputTokens || 0;
    this.stats.outputTokens += outputTokens || 0;
    this.bus?.emit('stats', this.stats);
  }
}
