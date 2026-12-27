import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInbox, inboxSeenKey, parseInboxSeen, snapshotSeen, type AdminAlert } from './admin-inbox';

test('seen key is scoped per admin user', () => {
  assert.equal(inboxSeenKey('u1'), 'adminInboxSeen:u1');
  assert.notEqual(inboxSeenKey('u1'), inboxSeenKey('u2'));
});

test('parseInboxSeen tolerates empty, broken and hostile values', () => {
  assert.deepEqual(parseInboxSeen(null), {});
  assert.deepEqual(parseInboxSeen(''), {});
  assert.deepEqual(parseInboxSeen('not json'), {});
  assert.deepEqual(parseInboxSeen('[]'), {});
  assert.deepEqual(parseInboxSeen('null'), {});
  assert.deepEqual(parseInboxSeen('{"reports":"3","jobs":-1,"approvals":2.9}'), { approvals: 2 });
});

test('new and grown alerts are unread; seen or shrinking counts are read', () => {
  const alerts: AdminAlert[] = [
    { id: 'reports', tone: 'warn', count: 3, href: '/admin/reports' },
    { id: 'jobs', tone: 'bad', count: 1, href: '/admin/jobs' },
    { id: 'approvals', tone: 'warn', count: 2, href: '/admin/approvals' },
    { id: 'maintenance', tone: 'bad', count: 1, href: '/admin/settings' },
  ];
  const view = buildInbox(alerts, { reports: 3, jobs: 2, approvals: 1 });
  assert.equal(view.total, 4);
  assert.equal(view.unread, 2); // approvals grew, maintenance is new
  assert.equal(view.alerts.find((a) => a.id === 'reports')?.unread, false);
  assert.equal(view.alerts.find((a) => a.id === 'jobs')?.unread, false);
  assert.equal(view.alerts.find((a) => a.id === 'approvals')?.unread, true);
  assert.equal(view.alerts.find((a) => a.id === 'maintenance')?.unread, true);
});

test('marking read snapshots every current alert', () => {
  const alerts: AdminAlert[] = [{ id: 'reports', tone: 'warn', count: 4, href: '/admin/reports' }];
  const seen = snapshotSeen(alerts);
  assert.deepEqual(seen, { reports: 4 });
  assert.equal(buildInbox(alerts, seen).unread, 0);
  const grown = buildInbox([{ ...alerts[0], count: 5 }], seen);
  assert.equal(grown.unread, 1);
  assert.equal(grown.alerts[0]?.unread, true);
});
