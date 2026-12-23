import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNT_EXPORT_CONTINUATION_ENDPOINT,
  ACCOUNT_EXPORT_VERSION,
  accountExportFilename,
  buildAccountExport,
  ownedSessionFilter,
  type AccountExportInput,
} from './account';

const at = '2026-11-21T10:00:00.000Z';

function fixture(): AccountExportInput {
  return {
    exportedAt: at,
    account: {
      id: 'user-1',
      email: 'a@example.test',
      displayName: 'A',
      role: 'user',
      showActivity: true,
      totpEnabled: true,
      createdAt: new Date(at),
    },
    profiles: [{ name: 'من', kidMode: true, isDefault: true, createdAt: at }],
    playlists: [{
      title: 'صبح',
      description: null,
      isPublic: false,
      createdAt: at,
      items: [{ track: { title: 't', artistName: 'ar', albumTitle: 'al' } }],
    }],
    likes: [{ createdAt: at, track: { title: 't', artistName: 'ar' } }],
    playEvents: [{ playedAt: at, track: { title: 't', artistName: 'ar' } }],
    artistFollows: [{ since: at, artist: { name: 'artist' } }],
    userFollows: [{ since: at, following: { displayName: 'friend' } }],
    deviceSync: {
      trackId: 'track-1',
      position: 42.5,
      isPlaying: true,
      shuffle: false,
      repeat: 'off',
      queueIds: ['track-2'],
      updatedAt: at,
    },
    comments: [{ body: 'nice', atSeconds: 12, createdAt: at, track: { title: 't', artistName: 'ar' } }],
  };
}

const document = buildAccountExport(fixture());

test('account export carries the documented shape, version and normalised dates', () => {
  assert.equal(document.version, ACCOUNT_EXPORT_VERSION);
  assert.equal(document.exportedAt, at);
  assert.deepEqual(Object.keys(document).sort(), [
    'account', 'comments', 'continuation', 'deviceSync', 'exportedAt', 'follows', 'likes', 'limits', 'playEvents', 'playlists', 'profileLikes', 'profilePlays', 'profiles', 'truncated', 'version',
  ]);
  assert.equal(document.continuation.endpoint, ACCOUNT_EXPORT_CONTINUATION_ENDPOINT);
  assert.deepEqual(document.profileLikes, []);
  assert.deepEqual(document.profilePlays, []);
  assert.equal(document.limits.likes, 5000);
  assert.equal(document.truncated.likes, false);
  assert.deepEqual(document.account, {
    id: 'user-1', email: 'a@example.test', displayName: 'A', role: 'user', showActivity: true, totpEnabled: true, createdAt: at,
  });
  assert.deepEqual(document.profiles, [{ name: 'من', kidMode: true, isDefault: true, createdAt: at }]);
  assert.deepEqual(document.playlists[0]!.items, [{ title: 't', artistName: 'ar', albumTitle: 'al' }]);
  assert.deepEqual(document.likes, [{ title: 't', artistName: 'ar', likedAt: at }]);
  assert.deepEqual(document.playEvents, [{ title: 't', artistName: 'ar', playedAt: at }]);
  assert.deepEqual(document.follows, {
    artists: [{ name: 'artist', since: at }],
    users: [{ displayName: 'friend', since: at }],
  });
  assert.deepEqual(document.comments, [{ title: 't', artistName: 'ar', atSeconds: 12, body: 'nice', createdAt: at }]);
});

test('account export includes device sync but no session or credential material', () => {
  assert.deepEqual(document.deviceSync, {
    trackId: 'track-1', position: 42.5, isPlaying: true, shuffle: false, repeat: 'off', queueIds: ['track-2'], updatedAt: at,
  });
  const serialised = JSON.stringify(document);
  for (const forbidden of [
    'passwordHash', 'tokenHash', 'totpSecret', 'inviteCode', 'inviteRole', 'streamUrl',
    'sourceUrl', 'sessionKey', 'searchText', 'apiKey', 'keyHash', 'lastfm',
  ]) {
    assert.ok(!serialised.includes(forbidden), `${forbidden} leaked into the account export`);
  }
});

test('account export has no data-driven keys beyond the contract', () => {
  assert.deepEqual(Object.keys(document.account).sort(), [
    'createdAt', 'displayName', 'email', 'id', 'role', 'showActivity', 'totpEnabled',
  ]);
  assert.deepEqual(Object.keys(document.follows).sort(), ['artists', 'users']);
  assert.deepEqual(Object.keys(document.playlists[0]!).sort(), ['createdAt', 'description', 'isPublic', 'items', 'title']);
});

test('account export carries profile-scoped likes and history with continuation metadata', () => {
  const input = fixture();
  input.profileLikes = [{ createdAt: at, profile: { name: 'کار' }, track: { title: 't', artistName: 'ar' } }];
  input.profilePlays = [{ playedAt: at, profile: { name: 'کار' }, track: { title: 't', artistName: 'ar' } }];
  const built = buildAccountExport(input);
  assert.deepEqual(built.profileLikes, [{ profileName: 'کار', title: 't', artistName: 'ar', likedAt: at }]);
  assert.deepEqual(built.profilePlays, [{ profileName: 'کار', title: 't', artistName: 'ar', playedAt: at }]);
  assert.equal(built.truncated.profileLikes, false);
});

test('account export handles a null device sync and empty collections', () => {
  const empty = buildAccountExport({
    account: fixture().account,
    profiles: [], playlists: [], likes: [], playEvents: [],
    artistFollows: [], userFollows: [], deviceSync: null, comments: [],
  });
  assert.equal(empty.deviceSync, null);
  assert.deepEqual(empty.follows, { artists: [], users: [] });
  assert.deepEqual(empty.profiles, []);
  assert.deepEqual(empty.comments, []);
});

test('account export does not alias mutable input arrays', () => {
  const input = fixture();
  const built = buildAccountExport(input);
  input.deviceSync!.queueIds.push('track-3');
  assert.deepEqual(built.deviceSync!.queueIds, ['track-2']);
});

test('ownedSessionFilter always pins the session id to its owner', () => {
  assert.deepEqual(ownedSessionFilter('user-1', 'session-9'), { id: 'session-9', userId: 'user-1' });
  // A guessed id from another account is still constrained by the caller's id,
  // so the DB predicate can never delete someone else's row.
  const filter = ownedSessionFilter('caller', 'victim-session');
  assert.equal(filter.userId, 'caller');
  assert.equal(filter.id, 'victim-session');
});

test('accountExportFilename is a dated JSON attachment name', () => {
  assert.equal(accountExportFilename(new Date('2026-11-21T23:59:00Z')), 'kanzhe-account-2026-11-21.json');
});
