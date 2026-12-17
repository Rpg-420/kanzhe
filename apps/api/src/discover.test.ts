import { test } from 'node:test';
import assert from 'node:assert/strict';
import fastify from 'fastify';
import { registerDiscoverRoutes, searchJioSaavn, searchDeezer, searchAudius, fetchAlbumTracks, pickStreamCandidates, isPreviewDemoUrl, resolverStreamUrl, sourceIdPrefix, sourceIdForItem, PREVIEW_ONLY_SOURCES } from './discover';

test('registerDiscoverRoutes registers /api/v1/discover/search and requires q', async () => {
  const app = fastify();
  await registerDiscoverRoutes(app);

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/discover/search',
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /پارامتر q لازم است/);
});

test('registerDiscoverRoutes accepts q parameter', async () => {
  const app = fastify();
  await registerDiscoverRoutes(app);

  // We mock or test that calling with empty results returns an items array
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/discover/search?q=test_query_nonexistent',
  });
  assert.equal(res.statusCode, 200);
  const data = res.json();
  assert.ok(Array.isArray(data.items));

  // Direct searches handle empty or failed fetch safely without throwing
  const saavnResults = await searchJioSaavn('nonexistent_track_for_unit_test_only');
  assert.ok(Array.isArray(saavnResults));
  const deezerResults = await searchDeezer('nonexistent_track_for_unit_test_only');
  assert.ok(Array.isArray(deezerResults));
});

test('POST /api/v1/discover/import rejects unauthenticated requests', async () => {
  const app = fastify();
  await registerDiscoverRoutes(app);

  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/discover/import',
    payload: { title: 'T', artist: 'A', streamUrl: 'https://cdn.test/1.mp3' },
  });
  assert.equal(res.statusCode, 401);
});

test('pickStreamCandidates keeps absolute URLs in order and drops the rest', () => {
  // The fallback used to stop at the first truthy value, so a relative or empty
  // string from one scraper hid a working SoundCloud URL behind it.
  assert.deepEqual(
    pickStreamCandidates('/relative/path.mp3', '', 'http://cdn.test/sc.m4a', undefined),
    ['http://cdn.test/sc.m4a'],
  );
  assert.deepEqual(
    pickStreamCandidates('https://persian.test/a.mp3', 'https://saavn.test/b.mp3', 'https://sc.test/c.m3u8'),
    ['https://persian.test/a.mp3', 'https://saavn.test/b.mp3', 'https://sc.test/c.m3u8'],
  );
  assert.deepEqual(pickStreamCandidates('  https://cdn.test/x.mp3  '), ['https://cdn.test/x.mp3']);
  // Duplicates are dropped so one source is never probed twice.
  assert.deepEqual(pickStreamCandidates('https://a.test/1', 'https://a.test/1'), ['https://a.test/1']);
  assert.deepEqual(pickStreamCandidates(null, undefined, ''), []);
  assert.deepEqual(pickStreamCandidates('ftp://a.test/1', '//a.test/2'), []);
});

test('preview clips are recognised by host, path and duration', () => {
  // Deezer serves its 30-second preview from this CDN.
  assert.equal(isPreviewDemoUrl('https://cdns-preview-3.dzcdn.net/stream/abc-128.mp3'), true);
  // Apple: both the audio host and the mzstatic preview path.
  assert.equal(isPreviewDemoUrl('https://audio-ssl.itunes.com/itunes-assets/Audio/v4/ab/x.m4a'), true);
  assert.equal(isPreviewDemoUrl('https://is1-ssl.mzstatic.com/image/thumb/x-preview.m4a'), true);
  assert.equal(isPreviewDemoUrl('https://cdn.example.com/preview/track.mp3'), true);
  // A 30-second file from anywhere is treated as a clip.
  assert.equal(isPreviewDemoUrl('https://cdn.example.com/t.mp3', 30), true);
});

test('a full track is not mistaken for a preview', () => {
  assert.equal(isPreviewDemoUrl('https://cdn1.soundcloud.test/audio/1.mp3', 214), false);
  assert.equal(isPreviewDemoUrl('https://dl.mytehranmusic.com/music/1405/09/04/x.mp3', 210), false);
  // Short, but from a crawler host that only ever serves whole files: an
  // interlude, not a demo.
  assert.equal(isPreviewDemoUrl('https://dl.mytehranmusic.com/music/1405/09/04/x.mp3', 40), false);
  // Nothing to go on at all is not a reason to refuse.
  assert.equal(isPreviewDemoUrl('not a url'), false);
});

test('preview-only providers are swapped for the resolver', () => {
  assert.ok(PREVIEW_ONLY_SOURCES.has('DEEZER'));
  assert.ok(PREVIEW_ONLY_SOURCES.has('ITUNES'));
  const url = resolverStreamUrl('BTS', 'SWIM');
  assert.match(url, /^\/api\/v1\/discover\/yt-search-stream\?q=/);
  assert.ok(decodeURIComponent(url).includes('BTS - SWIM'));
});

test('one prefix per source keeps sourceId keys from colliding across providers', () => {
  // Audius and Apple rows used to be stamped `saavn-…` because the importer only
  // had two branches, so an Audius track and a JioSaavn track with the same
  // upstream id produced the same sourceId and the second import overwrote the first.
  assert.equal(sourceIdPrefix('JIOSAAVN'), 'saavn');
  assert.equal(sourceIdPrefix('DEEZER'), 'deezer');
  assert.equal(sourceIdPrefix('AUDIUS'), 'audius');
  assert.equal(sourceIdPrefix('ITUNES'), 'itunes');
  assert.equal(sourceIdPrefix('SPOTIFY'), 'spalb');
  // Case/whitespace-insensitive: the callers pass a raw provider string.
  assert.equal(sourceIdPrefix(' jiosaavn '), 'saavn');
});

test('an unknown source still yields a usable, bounded prefix', () => {
  assert.equal(sourceIdPrefix('SOMECRAWLER'), 'somecr');
  assert.equal(sourceIdPrefix(''), 'crawl');
  assert.equal(sourceIdPrefix(undefined as unknown as string), 'crawl');
});

test('Audius search and album tracks keep the audius source label', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    const payload = url.includes('/v1/playlists/')
      ? {
          data: [{
            id: 't2',
            title: 'Album Track',
            duration: 200,
            user: { name: 'Artist' },
            artwork: { '480x480': 'https://cdn.test/cover.jpg' },
          }],
        }
      : {
          data: [{ id: 't1', title: 'Search Track', duration: 180, user: { name: 'Artist' } }],
        };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const hits = await searchAudius('term', 5);
    assert.equal(hits[0]?.source, 'audius');
    const album = await fetchAlbumTracks('playlist-1', 'AUDIUS');
    assert.equal(album.tracks[0]?.source, 'audius');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sourceIdForItem is stable so re-import dedupe can hit', () => {
  // Preview prefixes must not be doubled, and the legacy `yt-` prefix normalises
  // to the YouTube prefix the importer writes (`youtube-`).
  assert.equal(sourceIdForItem('YOUTUBE', 'yt-dQw4w9WgXcQ'), 'youtube-dQw4w9WgXcQ');
  assert.equal(sourceIdForItem('YOUTUBE', 'dQw4w9WgXcQ'), 'youtube-dQw4w9WgXcQ');
  assert.equal(sourceIdForItem('JIOSAAVN', 'saavn-12345'), 'saavn-12345');
  assert.equal(sourceIdForItem('JIOSAAVN', '12345'), 'saavn-12345');
  assert.equal(sourceIdForItem('AUDIUS', 'audius-abc'), 'audius-abc');
  assert.equal(sourceIdForItem('SPOTIFY', 'sp-trackid'), 'spalb-trackid');
  assert.equal(sourceIdForItem(' audius ', 'abc'), 'audius-abc');
});

test('sourceIdForItem falls back to a random suffix only when no id exists', () => {
  const first = sourceIdForItem('JIOSAAVN', '');
  const second = sourceIdForItem('JIOSAAVN', undefined);
  assert.match(first, /^saavn-\d+-[a-z0-9]+$/);
  assert.match(second, /^saavn-\d+-[a-z0-9]+$/);
  assert.notEqual(first, second);
});
