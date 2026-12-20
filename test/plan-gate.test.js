import test from 'node:test';
import assert from 'node:assert/strict';
import { tierRank, modelAllowed, filterAllowedModels } from '../src/upstream/plan-gate.js';

const models = [
  { id: 'openai/gpt-6.3-astra', plan: null, provider: 'OpenAI' },
  { id: 'google/gemini-4-neon', plan: 'ultra', provider: 'Google' },
  { id: 'anthropic/claude-opus-5.5', plan: 'ultra', provider: 'Anthropic' },
  { id: 'codex/gpt-6.3-astra', plan: null, provider: 'Codex' }
];

test('tier ranks follow free plus ultra max', () => {
  assert.equal(tierRank('free'), 0);
  assert.equal(tierRank('plus'), 1);
  assert.equal(tierRank('ultra'), 2);
  assert.equal(tierRank('max'), 3);
  assert.equal(tierRank(null), 0);
});

test('free plan user only gets the free model', () => {
  const user = { tier: 'plus', plan: 'free' };
  assert.equal(modelAllowed(models[0], user), true);
  assert.equal(modelAllowed(models[1], user), false);
  assert.equal(modelAllowed(models[2], user), false);
  assert.equal(modelAllowed(models[3], user), false);
  assert.deepEqual(filterAllowedModels(models, user).map((m) => m.id), ['openai/gpt-6.3-astra']);
});

test('ultra tier user gets all models', () => {
  const user = { tier: 'ultra', plan: 'ultra' };
  const allowed = filterAllowedModels(models, user);
  assert.equal(allowed.length, 4);
});

test('codex model requires non-free plan', () => {
  assert.equal(modelAllowed(models[3], { tier: 'plus', plan: 'free' }), false);
  assert.equal(modelAllowed(models[3], { tier: 'plus', plan: 'plus' }), true);
});

test('no plan field means always available', () => {
  assert.equal(modelAllowed({ id: 'x', plan: null }, null), true);
  assert.equal(modelAllowed({ id: 'x' }, {}), true);
});
