import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExportDocument, exportFilename, EXPORT_VERSION } from './library-export';

const at = '2026-11-17T10:00:00.000Z';

const document = buildExportDocument({
  exportedAt: at,
  user: { email: 'a@example.test', displayName: 'A', role: 'user', createdAt: new Date(at) },
  profiles: [{ name: 'من', kidMode: true, createdAt: at }],
  playlists: [{
    title: 'صبح',
    description: null,
    isPublic: false,
    createdAt: at,
    items: [{ track: { title: 't', artistName: 'ar', albumTitle: null } }],
  }],
  likes: [{ createdAt: at, track: { title: 't', artistName: 'ar' } }],
  history: [{ playedAt: at, track: { title: 't', artistName: 'ar' } }],
});

test('export document carries the documented shape and version', () => {
  assert.equal(document.version, EXPORT_VERSION);
  assert.equal(document.exportedAt, at);
  assert.deepEqual(document.user, { email: 'a@example.test', displayName: 'A', role: 'user', createdAt: at });
  assert.deepEqual(document.profiles, [{ name: 'من', kidMode: true, createdAt: at }]);
  assert.deepEqual(document.playlists[0]!.items, [{ title: 't', artistName: 'ar', albumTitle: null, addedAt: null }]);
  assert.deepEqual(document.likes, [{ title: 't', artistName: 'ar', likedAt: at }]);
  assert.deepEqual(document.history, [{ title: 't', artistName: 'ar', playedAt: at }]);
  assert.ok(!('archivedAt' in document));
});

test('export document never carries credentials or server paths', () => {
  const serialised = JSON.stringify(document);
  for (const forbidden of ['passwordHash', 'sessionKey', 'tokenHash', 'inviteCode', 'streamUrl', 'sourceUrl', 'searchText', 'syncedLyrics']) {
    assert.ok(!serialised.includes(forbidden), `${forbidden} leaked into the export`);
  }
});

test('export document has no data-driven keys beyond the contract', () => {
  assert.deepEqual(Object.keys(document).sort(), ['continuation', 'exportedAt', 'history', 'likes', 'limits', 'playlists', 'profiles', 'truncated', 'user', 'version']);
  assert.equal(document.continuation.endpoint, '/api/v1/me/export/continuation');
  assert.equal(document.limits.history, 5000);
  assert.equal(document.truncated.history, false);
});

test('export truncation is true only when rows exceed a cap', () => {
  const capped = buildExportDocument({
    exportedAt: at,
    user: { email: 'a@example.test', displayName: 'A', role: 'user', createdAt: at },
    profiles: Array.from({ length: 50 }, (_, i) => ({ name: `p${i}`, kidMode: false, createdAt: at })),
    playlists: [], likes: [], history: [],
  });
  assert.equal(capped.truncated.profiles, false);
  const over = buildExportDocument({
    exportedAt: at,
    user: { email: 'a@example.test', displayName: 'A', role: 'user', createdAt: at },
    profiles: Array.from({ length: 51 }, (_, i) => ({ name: `p${i}`, kidMode: false, createdAt: at })),
    playlists: [], likes: [], history: [],
  });
  assert.equal(over.truncated.profiles, true);
  assert.equal(over.profiles.length, 50);
});

test('exportFilename is a dated JSON attachment name', () => {
  assert.equal(exportFilename(new Date('2026-11-17T23:59:00Z')), 'kanzhe-export-2026-11-17.json');
});
