import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_RETENTION_DAYS, buildAuditWhere, validateRetentionDays } from './audit';

test('validateRetentionDays caps the window so Date maths cannot overflow', () => {
  assert.deepEqual(validateRetentionDays(MAX_RETENTION_DAYS), { ok: true, days: MAX_RETENTION_DAYS });
  assert.equal(validateRetentionDays(MAX_RETENTION_DAYS + 1).ok, false);
  assert.equal(validateRetentionDays(1e20).ok, false);
  assert.equal(validateRetentionDays('1e20').ok, false);
  assert.equal(validateRetentionDays(0).ok, true);
});

test('buildAuditWhere combines action, actor and date filters', () => {
  assert.equal(buildAuditWhere({}), undefined);
  assert.equal(buildAuditWhere({ action: '  ', actor: '', from: '', to: '' }), undefined);
  assert.equal(buildAuditWhere({ from: 'not-a-date' }), undefined);

  assert.deepEqual(buildAuditWhere({ action: ' track.update ' }), { action: 'track.update' });
  assert.deepEqual(buildAuditWhere({ actor: ' Ali@Example ' }), {
    actorEmail: { contains: 'Ali@Example', mode: 'insensitive' },
  });

  assert.deepEqual(buildAuditWhere({ targetType: ' user ', targetId: ' u1 ' }), {
    targetType: 'user',
    targetId: 'u1',
  });
  assert.deepEqual(buildAuditWhere({ targetType: '   ', targetId: '' }), undefined);
  assert.deepEqual(buildAuditWhere({ targetType: 'track', targetId: 't9', action: 'track.update' }), {
    action: 'track.update',
    targetType: 'track',
    targetId: 't9',
  });

  const range = buildAuditWhere({ from: '2026-03-21', to: '2026-03-22', action: 'user.ban' });
  assert.deepEqual(range, {
    action: 'user.ban',
    createdAt: {
      gte: new Date('2026-03-21T00:00:00.000Z'),
      lte: new Date('2026-03-22T23:59:59.999Z'),
    },
  });
});
