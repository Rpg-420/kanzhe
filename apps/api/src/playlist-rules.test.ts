import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRule, buildRuleQuery, RULE_SOURCES } from './playlist-rules';

/**
 * Pure rule parsing + query building (no database). The point of `parseRule`
 * being strict is that a saved rule must never quietly mean "everything": a
 * typo in a key, a decimal limit or an out-of-range window is a 400, not a
 * rule that matches the whole library.
 */
test('a minimal valid rule is accepted and gets a default sort', () => {
  const parsed = parseRule({ artistName: '  حامد همایون  ', limit: 25 });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.rule, { artistName: 'حامد همایون', limit: 25, sort: 'recent' });
});

test('a rule with every key is preserved', () => {
  const parsed = parseRule({ source: 'radiojavan', artistName: 'X', minPlays: 3, days: 30, limit: 10, sort: 'plays' });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.rule, {
    source: 'radiojavan', artistName: 'X', minPlays: 3, days: 30, limit: 10, sort: 'plays',
  });
});

test('unknown keys are rejected so a typo cannot silently do nothing', () => {
  const parsed = parseRule({ artist: 'X', limit: 10 });
  assert.equal(parsed.ok, false);
  assert.match(!parsed.ok ? parsed.error : '', /unknown key/);
});

test('a rule cannot be an accidental "everything"', () => {
  for (const rule of [{ limit: 10 }, { limit: 10, minPlays: 0 }]) {
    const parsed = parseRule(rule);
    assert.equal(parsed.ok, false, JSON.stringify(rule));
    assert.match(!parsed.ok ? parsed.error : '', /filter|sort/);
  }
  // …while a real filter alone is enough, and an explicit sort counts as intent.
  assert.equal(parseRule({ limit: 10, days: 7 }).ok, true);
  assert.equal(parseRule({ limit: 10, sort: 'recent' }).ok, true);
});

test('every number must be an integer inside its range', () => {
  const bad = [
    { limit: 0, artistName: 'X' },
    { limit: 201, artistName: 'X' },
    { limit: 10.5, artistName: 'X' },
    { limit: '10', artistName: 'X' },
    { limit: 10, artistName: 'X', minPlays: 1.5 },
    { limit: 10, artistName: 'X', minPlays: -1 },
    { limit: 10, artistName: 'X', minPlays: 100_001 },
    { limit: 10, artistName: 'X', days: 0 },
    { limit: 10, artistName: 'X', days: 3_651 },
    { limit: 10, artistName: 'X', days: 2.5 },
  ];
  for (const rule of bad) {
    const parsed = parseRule(rule);
    assert.equal(parsed.ok, false, JSON.stringify(rule));
  }
});

test('source must be a registry key, artistName is bounded, sort is one of three', () => {
  assert.equal(parseRule({ limit: 5, source: 'spotify' }).ok, false);
  assert.equal(parseRule({ limit: 5, source: RULE_SOURCES[0] }).ok, true);
  assert.equal(parseRule({ limit: 5, artistName: 'x'.repeat(121) }).ok, false);
  assert.equal(parseRule({ limit: 5, artistName: '   ' }).ok, false);
  assert.equal(parseRule({ limit: 5, artistName: 'X', sort: 'newest' }).ok, false);
  assert.equal(parseRule({ limit: 5, artistName: 'X', sort: 'title' }).ok, true);
});

test('a non-object rule is rejected', () => {
  for (const input of [null, undefined, 'rule', 42, ['limit']]) {
    const parsed = parseRule(input);
    assert.equal(parsed.ok, false, String(input));
  }
});

test('buildRuleQuery maps filters, ordering and the take bound', () => {
  const now = new Date('2026-01-31T00:00:00.000Z');
  const parsed = parseRule({ source: 'radiojavan', artistName: 'Hamed', minPlays: 5, days: 7, limit: 40, sort: 'plays' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const q = buildRuleQuery(parsed.rule, now);
  assert.deepEqual(q.where.hiddenFromPublic, false);
  assert.deepEqual(q.where.source, { equals: 'radiojavan', mode: 'insensitive' });
  assert.deepEqual(q.where.artistName, { equals: 'Hamed', mode: 'insensitive' });
  assert.deepEqual(q.take, 40);
  assert.equal(q.byPlayCount, true);
  assert.equal(q.minPlays, 5);
  assert.equal(q.playsSince?.toISOString(), '2026-01-24T00:00:00.000Z');
  // The same window is expressed on Track so a Track-only read stays correct.
  assert.deepEqual(q.where.playEvents, { some: { playedAt: { gte: new Date('2026-01-24T00:00:00.000Z') } } });
  assert.deepEqual(q.orderBy, [{ createdAt: 'desc' }, { id: 'asc' }]);
});

test('title sort is alphabetical and recent sort is newest-first', () => {
  const title = parseRule({ artistName: 'X', limit: 10, sort: 'title' });
  const recent = parseRule({ artistName: 'X', limit: 10, sort: 'recent' });
  const none = parseRule({ artistName: 'X', limit: 10 });
  assert.ok(title.ok && recent.ok && none.ok);
  if (!title.ok || !recent.ok || !none.ok) return;

  assert.deepEqual(buildRuleQuery(title.rule).orderBy, [{ title: 'asc' }, { createdAt: 'desc' }]);
  assert.deepEqual(buildRuleQuery(recent.rule).orderBy, [{ createdAt: 'desc' }, { id: 'asc' }]);
  assert.deepEqual(buildRuleQuery(none.rule).orderBy, [{ createdAt: 'desc' }, { id: 'asc' }], 'default is recent');
  assert.equal(buildRuleQuery(none.rule).playsSince, null, 'no window means all time');
  assert.equal(buildRuleQuery(none.rule).byPlayCount, false);
});

test('rules always exclude quarantined tracks and match source case-insensitively', () => {
  const parsed = parseRule({ source: 'radiojavan', limit: 10, sort: 'title' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const q = buildRuleQuery(parsed.rule);
  assert.deepEqual(q.where.hiddenFromPublic, false);
  assert.deepEqual(q.where.source, { equals: 'radiojavan', mode: 'insensitive' });
});
