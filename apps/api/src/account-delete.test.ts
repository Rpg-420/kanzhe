import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeletionPlan,
  validateDeleteConfirmation,
  CASCADE_MODELS,
  DELETE_CONFIRMATION_PHRASE,
} from './account-delete';

test('validateDeleteConfirmation accepts only the exact phrase', () => {
  assert.deepEqual(validateDeleteConfirmation({ confirm: 'DELETE MY ACCOUNT' }), { ok: true });
});

test('validateDeleteConfirmation rejects missing, wrong-typed and near-miss bodies', () => {
  const bad: unknown[] = [
    undefined,
    null,
    {},
    { confirm: undefined },
    { confirm: '' },
    { confirm: 'DELETE' },
    { confirm: 'delete my account' },
    { confirm: 'DELETE MY ACCOUN' },
    { confirm: 'DELETE MY ACCOUNT ' },
    { confirm: ' DELETE MY ACCOUNT' },
    { confirm: 123 },
    { confirm: ['DELETE MY ACCOUNT'] },
    'DELETE MY ACCOUNT',
  ];
  for (const body of bad) {
    const result = validateDeleteConfirmation(body);
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(body)}`);
    if (!result.ok) assert.ok(result.error.includes(DELETE_CONFIRMATION_PHRASE));
  }
});

test('buildDeletionPlan pins EVERY write to the caller id', () => {
  const plan = buildDeletionPlan('caller-1');
  assert.equal(plan.userId, 'caller-1');
  assert.deepEqual(plan.deleteUser, { where: { id: 'caller-1' } });
  for (const step of plan.explicitDeletes) {
    assert.deepEqual(step.where, { userId: 'caller-1' });
    assert.ok(!JSON.stringify(step).includes('victim'), 'no victim id may appear in a write filter');
  }
});

test('buildDeletionPlan covers the orphan-risk models explicitly', () => {
  const plan = buildDeletionPlan('user-42');
  const models = plan.explicitDeletes.map((step) => step.model).sort();
  // TelegramLinkToken has no FK relation to User; PlayEvent is SetNull.
  assert.deepEqual(models, ['playEvent', 'telegramLinkToken']);
});

test('buildDeletionPlan relies on cascades for sessions, keys and links', () => {
  const plan = buildDeletionPlan('user-42');
  for (const required of ['session', 'apiKey', 'telegramLink', 'lastfmLink']) {
    assert.ok(plan.cascadeModels.includes(required), `${required} must be cascade-covered`);
  }
  // Audit history is deliberately not personal data to erase here.
  assert.ok(!plan.cascadeModels.includes('auditLog'));
  assert.ok(!plan.explicitDeletes.some((step) => (step.model as string) === 'auditLog'));
});

test('buildDeletionPlan never produces an unscoped delete and is deterministic', () => {
  const a = buildDeletionPlan('u-1');
  const b = buildDeletionPlan('u-1');
  assert.deepEqual(a, b);
  assert.deepEqual(buildDeletionPlan('u-2').explicitDeletes, [
    { model: 'telegramLinkToken', where: { userId: 'u-2' } },
    { model: 'playEvent', where: { userId: 'u-2' } },
  ]);
  assert.notDeepEqual(a.explicitDeletes, buildDeletionPlan('u-2').explicitDeletes);
});

test('buildDeletionPlan refuses an empty id instead of building an unscoped delete', () => {
  for (const id of ['', undefined, null, 0]) {
    assert.throws(() => buildDeletionPlan(id as string), /userId is required/);
  }
});

test('cascade model list has no duplicates', () => {
  assert.equal(new Set(CASCADE_MODELS).size, CASCADE_MODELS.length);
});
