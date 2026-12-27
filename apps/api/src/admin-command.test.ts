import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSearchQuery,
  sortOpsAlerts,
  trackSearchHref,
  userSearchHref,
  SEARCH_MAX_LENGTH,
  SEARCH_MIN_LENGTH,
  type OpsAlert,
} from './admin-command';

test('normalizeSearchQuery drops one-character queries and collapses whitespace', () => {
  assert.equal(SEARCH_MIN_LENGTH, 2);
  assert.equal(normalizeSearchQuery(undefined), '');
  assert.equal(normalizeSearchQuery(null), '');
  assert.equal(normalizeSearchQuery(42), '');
  assert.equal(normalizeSearchQuery(''), '');
  assert.equal(normalizeSearchQuery('  a  '), '');
  assert.equal(normalizeSearchQuery('  ab  '), 'ab');
  assert.equal(normalizeSearchQuery('  گوگوش   من   '), 'گوگوش من');
  // A long paste is capped instead of turning into a giant LIKE pattern.
  const long = 'x'.repeat(SEARCH_MAX_LENGTH + 50);
  assert.equal(normalizeSearchQuery(long).length, SEARCH_MAX_LENGTH);
});

test('sortOpsAlerts puts bad alerts first, then stable by id', () => {
  const alerts: OpsAlert[] = [
    { id: 'reports', tone: 'warn', count: 2, href: '/admin/reports' },
    { id: 'jobs', tone: 'bad', count: 1, href: '/admin/jobs' },
    { id: 'approvals', tone: 'warn', count: 4, href: '/admin/approvals' },
    { id: 'downloads', tone: 'bad', count: 3, href: '/admin/downloads' },
  ];
  const sorted = sortOpsAlerts(alerts);
  assert.deepEqual(sorted.map((a) => a.id), ['downloads', 'jobs', 'approvals', 'reports']);
  // The input array is not mutated.
  assert.equal(alerts[0].id, 'reports');
});

test('search hrefs point at the owning admin screen and encode their subject', () => {
  assert.equal(userSearchHref('u-1'), '/admin/users/u-1');
  assert.equal(userSearchHref('a b'), '/admin/users/a%20b');
  // The tracks page reads ?q=, so Persian titles must arrive encoded.
  const href = trackSearchHref('سلام دنیا');
  assert.ok(href.startsWith('/admin/tracks?q='));
  assert.equal(decodeURIComponent(href.split('?q=')[1]), 'سلام دنیا');
});
