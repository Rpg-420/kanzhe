import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAudiusTrending, parseDeezerChart, parseItunesChart, syncChart, CHART_SOURCES } from './charts';

/**
 * These tests exist because the mapping from provider JSON to a catalogue row is
 * exactly what breaks silently when a provider changes shape — and because the
 * demo rule must hold for every provider: no row may be built from a preview URL.
 */

test('deezer rows are built from the resolver, never from the preview clip', () => {
  const items = parseDeezerChart({
    data: [
      { id: 123, title: 'Tit le', duration: 210, artist: { name: 'Art ist' }, album: { title: 'Alb', cover_big: 'https://img/big.jpg' } },
      { id: 124, title: '  ', duration: 100, artist: { name: 'X' } },
      { id: 125, title: 'No artist', artist: {} },
    ],
  });
  assert.equal(items.length, 1, 'blank title and missing artist are dropped');
  const [row] = items;
  assert.equal(row.source, 'DEEZER');
  assert.equal(row.duration, 210);
  assert.equal(row.coverUrl, 'https://img/big.jpg');
  assert.equal(row.albumTitle, 'Alb');
  assert.match(row.streamUrl, /\/discover\/yt-search(?:-stream\?q=|\/)/, 'audio comes from our resolver');
  assert.ok(!/dzcdn|preview/i.test(row.streamUrl), 'a Deezer preview URL must never be stored');
  assert.equal(row.sourceId, 'deezer-chart-123');
});

test('deezer duration falls back to 0 rather than NaN', () => {
  const [row] = parseDeezerChart({ data: [{ id: 1, title: 'T', artist: { name: 'A' } }] });
  assert.equal(row.duration, 0);
  assert.equal(row.albumTitle, null);
});

test('itunes rows take the largest artwork and keep duration unknown', () => {
  const items = parseItunesChart({
    feed: {
      entry: [
        {
          'im:name': { label: ' Song ' },
          'im:artist': { label: ' Artist ' },
          'im:image': [{ label: 'https://img/55.jpg' }, { label: 'https://img/170.jpg' }],
          id: { attributes: { 'im:id': '999' } },
        },
        { 'im:name': { label: 'Only title' } },
      ],
    },
  });
  assert.equal(items.length, 1);
  const [row] = items;
  assert.equal(row.title, 'Song');
  assert.equal(row.artistName, 'Artist');
  assert.equal(row.coverUrl, 'https://img/170.jpg', 'the last image in the ordered array is the largest');
  assert.equal(row.duration, 0, 'the feed carries no duration: a truthful zero, not a guess');
  assert.equal(row.sourceId, 'itunes-chart-999');
  assert.ok(!/audio-ssl|itunes\.apple\.com/.test(row.streamUrl), 'an Apple preview host must never be stored');
});

test('audius rows point at the real file, so no resolving is needed', () => {
  const items = parseAudiusTrending({
    data: [
      { id: 'abc DEF', title: 'Track', duration: 180, user: { name: 'Producer' }, artwork: { '150x150': 'https://a/150.jpg', '480x480': 'https://a/480.jpg' } },
      { id: 'x', title: 'Handle only', user: { handle: 'someone' } },
      { id: '', title: 'No id', user: { name: 'A' } },
      { id: 'y', duration: 10, user: { name: 'A' } },
    ],
  });
  assert.equal(items.length, 2, 'rows without an id or a title are dropped');
  const [first, second] = items;
  assert.equal(first.coverUrl, 'https://a/480.jpg');
  assert.equal(first.duration, 180);
  assert.ok(
    first.streamUrl.startsWith('https://discoveryprovider.audius.co/v1/tracks/abc%20DEF/stream?app_name='),
    'the Audius id is encoded into the real stream endpoint',
  );
  assert.equal(second.artistName, 'someone', 'the handle stands in when the display name is missing');
});

test('syncChart refuses an unknown provider instead of guessing', async () => {
  await assert.rejects(() => syncChart('spotify', 5), /unknown chart source/);
  assert.deepEqual([...CHART_SOURCES], ['deezer', 'itunes', 'audius']);
});

test('provider genres are captured, and Audius podcast episodes are not tracks', () => {
  const [itunes] = parseItunesChart({
    feed: {
      entry: [
        {
          'im:name': { label: 'Song' },
          'im:artist': { label: 'Artist' },
          'im:image': [{ label: 'https://img/170.jpg' }],
          category: { attributes: { label: 'Alternative', term: 'Alternative' } },
        },
      ],
    },
  });
  assert.equal(itunes.genre, 'Alternative');

  const audius = parseAudiusTrending({
    data: [
      { id: 'a', title: 'Techno thing', duration: 200, genre: 'Electronic - Techno', user: { name: 'x' } },
      { id: 'b', title: 'Episode 12', duration: 3000, genre: 'Podcasts', user: { name: 'y' } },
    ],
  });
  assert.equal(audius.length, 1, 'a podcast episode in the music chart is skipped');
  assert.equal(audius[0].genre, 'Electronic - Techno');

  const [deezer] = parseDeezerChart({ data: [{ id: 7, title: 'T', artist: { name: 'A' } }] });
  assert.equal(deezer.genre ?? null, null, 'Deezer charts carry no genre');
});
