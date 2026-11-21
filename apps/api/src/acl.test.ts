import { test } from 'node:test';
import assert from 'node:assert/strict';
import { can, scopesAllow, hasAnyAdmin, hasPersonalAccess, hasPersonalWrite, isValidApiScope, PERSONAL_READ_SCOPE, PERSONAL_WRITE_SCOPE } from './acl';

test('scopesAllow understands module, module:action and coarse grants', () => {
  assert.equal(scopesAllow(['tracks'], 'tracks', 'read'), true);
  assert.equal(scopesAllow(['tracks'], 'tracks', 'write'), true);
  assert.equal(scopesAllow(['tracks:read'], 'tracks', 'read'), true);
  assert.equal(scopesAllow(['tracks:read'], 'tracks', 'write'), false);
  // A write grant implies read, never the reverse.
  assert.equal(scopesAllow(['tracks:write'], 'tracks', 'read'), true);
  assert.equal(scopesAllow(['read'], 'tracks', 'read'), true);
  // The coarse `read` grant is catalogue-only: sensitive modules need naming.
  assert.equal(scopesAllow(['read'], 'backup', 'read'), false);
  assert.equal(scopesAllow(['backup:read'], 'backup', 'read'), true);
  assert.equal(scopesAllow(['backup'], 'backup', 'read'), true);
  assert.equal(scopesAllow(['read'], 'backup', 'write'), false);
  assert.equal(scopesAllow(['*'], 'keys', 'write'), true);
  assert.equal(scopesAllow(['admin'], 'keys', 'write'), true);
  assert.equal(scopesAllow([], 'tracks', 'read'), false);
});

test('a coarse read/write grant never opens a sensitive module', () => {
  const sensitive = ['users', 'keys', 'backup', 'audit', 'config', 'webhooks'] as const;
  for (const module of sensitive) {
    assert.equal(scopesAllow(['read'], module, 'read'), false, `read → ${module}`);
    assert.equal(scopesAllow(['write'], module, 'write'), false, `write → ${module}`);
    assert.equal(scopesAllow(['write'], module, 'read'), false, `write → ${module}:read`);
    // An explicit grant still works, in either spelling.
    assert.equal(scopesAllow([module], module, 'read'), true, `${module} → ${module}`);
    assert.equal(scopesAllow([`${module}:read`], module, 'read'), true, `${module}:read → ${module}`);
  }
  // Non-sensitive modules keep the coarse grant (the telegram bot's use case).
  for (const module of ['tracks', 'ingest', 'downloads', 'analytics', 'sources', 'jobs'] as const) {
    assert.equal(scopesAllow(['read'], module, 'read'), true, `read → ${module}`);
  }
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

test('hasAnyAdmin gates the panel on having at least one admin module', () => {
  // superadmin always; the old `sources:read` key locked moderators out.
  assert.equal(hasAnyAdmin('superadmin'), true);
  assert.equal(hasAnyAdmin('moderator'), true); // tracks/downloads/audit/analytics, no sources
  assert.equal(hasAnyAdmin('editor'), true);
  assert.equal(hasAnyAdmin('viewer'), true);
  // Plain users and unknown roles reach nothing.
  assert.equal(hasAnyAdmin('user'), false);
  assert.equal(hasAnyAdmin('nobody'), false);
});

test('hasAnyAdmin for a bot follows its scopes, not a role', () => {
  assert.equal(hasAnyAdmin('bot'), false); // no scopes -> no panel
  assert.equal(hasAnyAdmin('bot', ['*']), true);
  assert.equal(hasAnyAdmin('bot', ['admin']), true);
  assert.equal(hasAnyAdmin('bot', ['read']), true);
  assert.equal(hasAnyAdmin('bot', ['tracks:read']), true); // module prefix counts
  assert.equal(hasAnyAdmin('bot', ['nonexistent:read']), false);
});

test('personal data needs a session or an explicit personal read/write scope', () => {
  // Sessions keep their current behaviour.
  assert.equal(hasPersonalAccess({ kind: 'session' }), true);
  assert.equal(hasPersonalWrite({ kind: 'session' }), true);
  // A key authenticates as its owner but never inherits owner-level access.
  assert.equal(hasPersonalAccess({ kind: 'apiKey' }), false);
  assert.equal(hasPersonalWrite({ kind: 'apiKey' }), false);
  assert.equal(hasPersonalAccess({ kind: 'apiKey', scopes: ['read'] }), false);
  assert.equal(hasPersonalWrite({ kind: 'apiKey', scopes: ['write'] }), false);
  assert.equal(hasPersonalAccess({ kind: 'apiKey', scopes: ['tracks:read'] }), false);
  assert.equal(hasPersonalWrite({ kind: 'apiKey', scopes: ['tracks:write'] }), false);
  // Coarse admin grants must not silently open personal data either: the scope
  // has to be named explicitly.
  for (const scope of ['*', 'admin']) {
    assert.equal(hasPersonalAccess({ kind: 'apiKey', scopes: [scope] }), false);
    assert.equal(hasPersonalWrite({ kind: 'apiKey', scopes: [scope] }), false);
  }
  assert.equal(hasPersonalAccess({ kind: 'apiKey', scopes: [PERSONAL_READ_SCOPE] }), true);
  assert.equal(hasPersonalAccess({ kind: 'apiKey', scopes: [PERSONAL_WRITE_SCOPE] }), true);
  assert.equal(hasPersonalAccess({ kind: 'apiKey', scopes: ['tracks:read', PERSONAL_READ_SCOPE] }), true);
});

test('personal:read can read but cannot authorize any personal mutation', () => {
  const readOnly = { kind: 'apiKey' as const, scopes: [PERSONAL_READ_SCOPE] };
  assert.equal(hasPersonalAccess(readOnly), true);
  assert.equal(hasPersonalWrite(readOnly), false);
  const writeKey = { kind: 'apiKey' as const, scopes: [PERSONAL_WRITE_SCOPE] };
  assert.equal(hasPersonalWrite(writeKey), true);
  // Write implies read, just like module write scopes; read never implies write.
  assert.equal(hasPersonalAccess(writeKey), true);
});

test('api-key scope validation accepts personal read/write and rejects malformed values', () => {
  for (const good of ['tracks', 'tracks:read', 'tracks:write', PERSONAL_READ_SCOPE, PERSONAL_WRITE_SCOPE, 'read', 'write', '*']) {
    assert.equal(isValidApiScope(good), true, String(good));
  }
  for (const bad of ['', 'TRACKS', 'tracks:admin', 'x:y:z', 'a b', 'personal-read', 42, null, undefined]) {
    assert.equal(isValidApiScope(bad), false, String(bad));
  }
});
