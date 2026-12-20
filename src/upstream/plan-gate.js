const TIER_RANK = { free: 0, plus: 1, ultra: 2, max: 3 };

export function tierRank(value) {
  if (value == null || value === '') return 0;
  return TIER_RANK[String(value).toLowerCase()] ?? 0;
}

export function modelAllowed(model, user) {
  if (!model) return false;
  const id = String(model.id || '');
  const isCodex = id.startsWith('codex/') || String(model.provider || '').toLowerCase() === 'codex';
  if (isCodex) {
    const plan = user?.plan ?? 'free';
    return String(plan).toLowerCase() !== 'free';
  }
  const plan = model.plan;
  if (!plan) return true;
  const tier = user?.tier ?? user?.plan ?? 'free';
  return tierRank(tier) >= tierRank(plan);
}

export function filterAllowedModels(models, user) {
  return (models || []).filter((m) => modelAllowed(m, user));
}

export function annotateModels(models, user) {
  return (models || []).map((m) => ({ ...m, allowed: modelAllowed(m, user) }));
}
