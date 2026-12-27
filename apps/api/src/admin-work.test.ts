import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanHref, filterSuggestions, parseDueAt, parsePriority, suggestionSourceKey } from './admin-work';

test('cleanHref accepts only in-panel routes', () => {
  assert.equal(cleanHref('/admin/jobs?resourceId=abc'), '/admin/jobs?resourceId=abc');
  assert.equal(cleanHref('  /admin/tracks  '), '/admin/tracks');
  assert.equal(cleanHref(''), null);
  assert.equal(cleanHref(null), null);
  assert.equal(cleanHref('https://evil.example/x'), undefined);
  assert.equal(cleanHref('//evil.example'), undefined);
  assert.equal(cleanHref('/admin/a b'), undefined);
  assert.equal(cleanHref(42), undefined);
});

test('parsePriority only allows the three known priorities', () => {
  assert.equal(parsePriority('low'), 'low');
  assert.equal(parsePriority('normal'), 'normal');
  assert.equal(parsePriority('high'), 'high');
  assert.equal(parsePriority('urgent'), null);
  assert.equal(parsePriority(undefined), null);
});

test('parseDueAt validates ISO dates in range and treats empty as cleared', () => {
  assert.equal(parseDueAt(null), null);
  assert.equal(parseDueAt(''), null);
  const ok = parseDueAt('2026-12-30T12:00:00.000Z');
  assert.ok(ok instanceof Date);
  assert.equal(ok?.toISOString(), '2026-12-30T12:00:00.000Z');
  assert.equal(parseDueAt('not-a-date'), undefined);
  assert.equal(parseDueAt('1999-01-01T00:00:00.000Z'), undefined);
  assert.equal(parseDueAt(12345), undefined);
});

test('filterSuggestions drops promoted items and uses a stable prefix', () => {
  assert.equal(suggestionSourceKey('jobs'), 'assistant:jobs');
  const items = [{ id: 'jobs' }, { id: 'downloads' }, { id: 'reports' }];
  const kept = filterSuggestions(items, ['assistant:jobs', 'assistant:backup-none']);
  assert.deepEqual(kept.map((i) => i.id), ['downloads', 'reports']);
});
