import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAssignableRole, roleChangeError } from './user-admin';

test('only login roles are assignable', () => {
  for (const role of ['user', 'moderator', 'editor', 'superadmin']) {
    assert.equal(isAssignableRole(role), true);
  }
  for (const role of ['bot', 'viewer', 'ADMIN', '', null, 42]) {
    assert.equal(isAssignableRole(role), false);
  }
});

test('an operator can never change their own role', () => {
  assert.match(
    roleChangeError({
      actorId: 'admin-1',
      target: { id: 'admin-1', role: 'superadmin' },
      role: 'editor',
      superadminCount: 2,
    }) ?? '',
    /خودت/,
  );
});

test('the last superadmin cannot be demoted', () => {
  assert.match(
    roleChangeError({
      actorId: 'admin-1',
      target: { id: 'admin-2', role: 'superadmin' },
      role: 'editor',
      superadminCount: 1,
    }) ?? '',
    /آخرین سوپرادمین/,
  );
  assert.equal(
    roleChangeError({
      actorId: 'admin-1',
      target: { id: 'admin-2', role: 'superadmin' },
      role: 'editor',
      superadminCount: 2,
    }),
    null,
  );
});

test('valid promotions and no-ops are allowed, unknown roles are refused', () => {
  assert.equal(
    roleChangeError({ actorId: 'admin-1', target: { id: 'user-1', role: 'user' }, role: 'editor', superadminCount: 1 }),
    null,
  );
  assert.equal(
    roleChangeError({ actorId: 'admin-1', target: { id: 'user-1', role: 'editor' }, role: 'editor', superadminCount: 1 }),
    null,
  );
  assert.match(
    roleChangeError({ actorId: 'admin-1', target: { id: 'user-1', role: 'user' }, role: 'owner', superadminCount: 1 }) ?? '',
    /نقش معتبر نیست/,
  );
});
