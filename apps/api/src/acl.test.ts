import { test } from 'node:test';
import assert from 'node:assert/strict';
import { can, scopesAllow } from './acl';

test('scopesAllow understands module, module:action and coarse grants', () => {
  assert.equal(scopesAllow(['tracks'], 'tracks', 'read'), true);
  assert.equal(scopesAllow(['tracks'], 'tracks', 'write'), true);
  assert.equal(scopesAllow(['tracks:read'], 'tracks', 'read'), true);
  assert.equal(scopesAllow(['tracks:read'], 'tracks', 'write'), false);
  // A write grant implies read, never the reverse.
  assert.equal(scopesAllow(['tracks:write'], 'tracks', 'read'), true);
  assert.equal(scopesAllow(['read'], 'backup', 'read'), true);
  assert.equal(scopesAllow(['read'], 'backup', 'write'), false);
  assert.equal(scopesAllow(['*'], 'keys', 'write'), true);
  assert.equal(scopesAllow(['admin'], 'keys', 'write'), true);
  assert.equal(scopesAllow([], 'tracks', 'read'), false);
});

test('a bot key is constrained by its own scopes, never by its owner role', () => {
  assert.equal(can('bot', 'tracks', 'read', ['tracks']), true);
  assert.equal(can('bot', 'tracks', 'write', ['tracks:read']), false);
  assert.equal(can('bot', 'keys', 'write', ['tracks']), false);
  assert.equal(can('bot', 'backup', 'read', []), false);
  assert.equal(can('bot', 'backup', 'read', ['backup:read']), true);
});

test('role-based roles are unchanged by the scope argument', () => {
  assert.equal(can('editor', 'tracks', 'write'), true);
  assert.equal(can('viewer', 'tracks', 'write'), false);
  assert.equal(can('superadmin', 'keys', 'write'), true);
  assert.equal(can('user', 'tracks', 'read'), false);
});
