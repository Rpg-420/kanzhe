import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audiencesForUser, noticeIsLive } from './admin-notices';

test('noticeIsLive respects active flag and the date window', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  assert.equal(noticeIsLive({ active: true, startsAt: '2026-12-27T00:00:00Z', endsAt: null }, now), true);
  assert.equal(noticeIsLive({ active: false, startsAt: '2026-12-27T00:00:00Z', endsAt: null }, now), false);
  assert.equal(noticeIsLive({ active: true, startsAt: '2026-12-28T00:00:00Z', endsAt: null }, now), false);
  assert.equal(noticeIsLive({ active: true, startsAt: '2026-12-26T00:00:00Z', endsAt: '2026-12-26T23:59:59Z' }, now), false);
  assert.equal(noticeIsLive({ active: true, startsAt: '2026-12-26T00:00:00Z', endsAt: '2027-01-02T00:00:00Z' }, now), true);
});

test('audiencesForUser covers all, verification state and admins', () => {
  assert.deepEqual(audiencesForUser(true, false), ['all', 'verified']);
  assert.deepEqual(audiencesForUser(false, false), ['all', 'unverified']);
  assert.deepEqual(audiencesForUser(false, true), ['all', 'unverified', 'admins']);
  assert.deepEqual(audiencesForUser(true, true), ['all', 'verified', 'admins']);
});
