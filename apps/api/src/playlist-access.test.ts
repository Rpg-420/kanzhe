import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEditPlaylist, canManagePlaylist, playlistRole } from './playlist-access';

test('the owner outranks a stale membership row', () => {
  assert.equal(playlistRole('owner-1', 'owner-1', { role: 'viewer' }), 'owner');
});

test('members resolve to their stored role, unknown roles are rejected', () => {
  assert.equal(playlistRole('owner-1', 'user-1', { role: 'editor' }), 'editor');
  assert.equal(playlistRole('owner-1', 'user-1', { role: 'viewer' }), 'viewer');
  assert.equal(playlistRole('owner-1', 'user-1', { role: 'superadmin' }), null);
  assert.equal(playlistRole('owner-1', 'user-1', null), null);
  assert.equal(playlistRole('owner-1', null, { role: 'editor' }), null);
});

test('viewers cannot edit or manage; editors can edit but not manage', () => {
  assert.equal(canEditPlaylist('owner'), true);
  assert.equal(canEditPlaylist('editor'), true);
  assert.equal(canEditPlaylist('viewer'), false);
  assert.equal(canEditPlaylist(null), false);

  assert.equal(canManagePlaylist('owner'), true);
  assert.equal(canManagePlaylist('editor'), false);
  assert.equal(canManagePlaylist('viewer'), false);
});
