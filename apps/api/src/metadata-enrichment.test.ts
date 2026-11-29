import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LRCLIB_ENDPOINT,
  LRCLIB_SEARCH_ENDPOINT,
  LYRICS_OVH_ENDPOINT,
  MUSICBRAINZ_ENDPOINT,
  NO_LYRICS,
  buildLrclibUrl,
  buildLrclibSearchUrl,
  buildLyricsOvhUrl,
  parseLyricsOvhJson,
  parseLrclibJson,
  parseLrcLines,
  fetchLyrics,
  buildMusicBrainzUrl,
  parseMusicBrainzRelease,
  fetchRelease,
  type FetchLike,
} from './metadata-enrichment';
import { ResponseTooLargeError, withByteBudget } from './lib/safe-fetch';

/** A tiny injected fetch that records calls — no live network in any test. */
function recordingFetch(res: Response, calls: Array<{ url: string; init?: RequestInit }> = []): FetchLike {
  return async (input, init) => {
    calls.push({ url: String(input), init });
    return res;
  };
}

const jsonResponse = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

/* ── LRCLIB lyrics ───────────────────────────────────────────────────────── */

test('buildLrclibUrl encodes artist/title/album/duration into the documented endpoint', () => {
  const url = new URL(buildLrclibUrl({
    artistName: 'Hamid Hami',
    trackName: 'Baran & Snow',
    albumName: 'Album X',
    duration: 213,
  }));
  assert.equal(url.origin + url.pathname, LRCLIB_ENDPOINT);
  assert.equal(url.searchParams.get('artist_name'), 'Hamid Hami');
  assert.equal(url.searchParams.get('track_name'), 'Baran & Snow');
  assert.equal(url.searchParams.get('album_name'), 'Album X');
  assert.equal(url.searchParams.get('duration'), '213');
});

test('buildLrclibUrl omits optional album and duration when absent', () => {
  const url = new URL(buildLrclibUrl({ artistName: 'A', trackName: 'T' }));
  assert.equal(url.searchParams.has('album_name'), false);
  assert.equal(url.searchParams.has('duration'), false);
});

test('buildLrclibSearchUrl formats query parameter', () => {
  const url = new URL(buildLrclibSearchUrl({ artistName: 'Ebi', trackName: 'Gole Yakh' }));
  assert.equal(url.origin + url.pathname, LRCLIB_SEARCH_ENDPOINT);
  assert.equal(url.searchParams.get('q'), 'Ebi Gole Yakh');
});

test('buildLyricsOvhUrl and parseLyricsOvhJson correctly parse plain lyrics fallback', () => {
  const url = buildLyricsOvhUrl({ artistName: 'Adele', trackName: 'Hello' });
  assert.equal(url, `${LYRICS_OVH_ENDPOINT}/Adele/Hello`);

  const parsed = parseLyricsOvhJson({ lyrics: 'Hello from the other side\nI must have called' });
  assert.equal(parsed.found, true);
  assert.equal(parsed.syncedLyrics, null);
  assert.equal(parsed.plainLyrics, 'Hello from the other side\nI must have called');
  assert.equal(parsed.lyrics, 'Hello from the other side\nI must have called');

  assert.equal(parseLyricsOvhJson(null).found, false);
  assert.equal(parseLyricsOvhJson({}).found, false);
});

test('parseLrclibJson prefers synced lyrics but keeps plain as a fallback', () => {
  assert.deepEqual(
    parseLrclibJson({ syncedLyrics: '[00:01.00]line', plainLyrics: 'line', id: 7 }),
    { syncedLyrics: '[00:01.00]line', plainLyrics: 'line', lyrics: '[00:01.00]line', found: true },
  );
  assert.deepEqual(
    parseLrclibJson({ syncedLyrics: null, plainLyrics: 'plain only' }),
    { syncedLyrics: null, plainLyrics: 'plain only', lyrics: 'plain only', found: true },
  );
});

test('parseLrclibJson treats empty/malformed payloads as not found', () => {
  for (const bad of [null, undefined, 42, 'nope', { syncedLyrics: 5, plainLyrics: {} }, { syncedLyrics: '', plainLyrics: null }, []]) {
    assert.equal(parseLrclibJson(bad).found, false, `unexpected match for ${JSON.stringify(bad)}`);
    assert.equal(parseLrclibJson(bad).lyrics, null);
  }
});

test('parseLrclibJson accepts a search-style array by reading its first entry', () => {
  const result = parseLrclibJson([{ syncedLyrics: '[00:02.00]x', plainLyrics: 'x' }, { syncedLyrics: 'other' }]);
  assert.equal(result.lyrics, '[00:02.00]x');
});

test('parseLrcLines turns time tags into ordered cues and ignores metadata tags', () => {
  const lines = parseLrcLines('[ar:Some Artist]\n[00:15.80]second\n[00:12.30]first\n[00:15.80]again');
  assert.deepEqual(lines, [
    { at: 12.3, text: 'first' },
    { at: 15.8, text: 'second' },
    { at: 15.8, text: 'again' },
  ]);
});

test('parseLrcLines expands multiple tags on one line and strips word-level cues', () => {
  const lines = parseLrcLines('[00:01.00][00:02.00]<00:01.00>hel<00:01.50>lo');
  assert.deepEqual(lines, [
    { at: 1, text: 'hello' },
    { at: 2, text: 'hello' },
  ]);
});

test('parseLrcLines expands an optional hours field into seconds', () => {
  const lines = parseLrcLines('[01:02:03.50]hour\n[00:01:30]minute\n[1:00:00]one-hour');
  assert.deepEqual(lines, [
    { at: 90, text: 'minute' },
    { at: 3600, text: 'one-hour' },
    { at: 3723.5, text: 'hour' },
  ]);
});

test('parseLrcLines returns no cues for plain or missing lyrics', () => {
  assert.deepEqual(parseLrcLines('just plain text'), []);
  assert.deepEqual(parseLrcLines(null), []);
  assert.deepEqual(parseLrcLines(undefined), []);
});

test('fetchLyrics uses the injected fetch and returns parsed lyrics', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = recordingFetch(
    jsonResponse({ syncedLyrics: '[00:03.00]hello', plainLyrics: 'hello' }),
    calls,
  );
  const result = await fetchLyrics(
    { artistName: 'A B', trackName: 'T', duration: 42 },
    { fetch: fetchImpl },
  );
  assert.equal(result.lyrics, '[00:03.00]hello');
  assert.equal(result.found, true);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get('duration'), '42');
  const headers = calls[0].init?.headers as Record<string, string> | undefined;
  assert.ok(headers?.['User-Agent'], 'a User-Agent is sent');
});

test('fetchLyrics reports not found on a non-ok response without parsing the body', async () => {
  const result = await fetchLyrics(
    { artistName: 'A', trackName: 'T' },
    { fetch: recordingFetch(jsonResponse({ syncedLyrics: 'ignored' }, 404)) },
  );
  assert.deepEqual(result, NO_LYRICS);
});

test('fetchLyrics tolerates a malformed JSON body', async () => {
  const bad = new Response('not json', { status: 200 });
  const result = await fetchLyrics(
    { artistName: 'A', trackName: 'T' },
    { fetch: recordingFetch(bad) },
  );
  assert.equal(result.found, false);
});

test('fetchLyrics returns typed not-found when the fetch is rejected', async () => {
  const rejected: FetchLike = async () => { throw new Error('network down'); };
  const result = await fetchLyrics({ artistName: 'A', trackName: 'T' }, { fetch: rejected });
  assert.deepEqual(result, NO_LYRICS);
});

test('fetchLyrics falls back to lyrics.ovh when LRCLIB has no match', async () => {
  const customFetch: FetchLike = async (input) => {
    const url = String(input);
    if (url.includes('lrclib.net')) {
      return jsonResponse({ error: 'not found' }, 404);
    }
    if (url.includes('lyrics.ovh')) {
      return jsonResponse({ lyrics: 'Fallback plain words' }, 200);
    }
    return jsonResponse({}, 404);
  };

  const result = await fetchLyrics({ artistName: 'Artist', trackName: 'Track' }, { fetch: customFetch });
  assert.equal(result.found, true);
  assert.equal(result.syncedLyrics, null);
  assert.equal(result.plainLyrics, 'Fallback plain words');
  assert.equal(result.lyrics, 'Fallback plain words');
});

test('fetchLyrics treats a body over the shared byte budget as not found', async () => {
  // `withByteBudget` is what every safeFetch response is wrapped in; a capped
  // body must surface as a typed miss, never as an exception at the caller.
  const capped = withByteBudget(
    jsonResponse({ syncedLyrics: '[00:01.00]' + 'x'.repeat(500) }),
    32,
  );
  const result = await fetchLyrics({ artistName: 'A', trackName: 'T' }, { fetch: recordingFetch(capped) });
  assert.deepEqual(result, NO_LYRICS);
});

/* ── MusicBrainz-style release fields ────────────────────────────────────── */

const MBID = '3f1c2a7e-9b4d-4c8a-8e21-0d6f5a3b7c90';

const MB_RELEASE = {
  id: MBID,
  title: 'Baran',
  date: '2021-03-04',
  country: 'IR',
  barcode: '1234567890123',
  'artist-credit': [
    { name: 'Hamid Hami', artist: { id: 'artist-1' } },
    { joinphrase: ' feat. ', name: 'Guest', artist: { id: 'artist-2' } },
  ],
  media: [{ format: 'Digital Media', 'track-count': 12, tracks: [] }],
  'cover-art-archive': { front: true },
};

const MUSIC_RELEASE = {
  mbid: MBID,
  title: 'Baran',
  artist: 'Hamid Hami feat. Guest',
  releaseDate: '2021-03-04',
  year: 2021,
  country: 'IR',
  barcode: '1234567890123',
  trackCount: 12,
  format: 'Digital Media',
  coverArtUrl: `https://coverartarchive.org/release/${MBID}/front`,
};

test('buildMusicBrainzUrl queries the release endpoint with fmt=json', () => {
  const url = new URL(buildMusicBrainzUrl({ artist: 'Hamid Hami', title: 'Baran' }));
  assert.equal(url.origin + url.pathname, MUSICBRAINZ_ENDPOINT);
  assert.equal(url.searchParams.get('query'), 'artist:"Hamid Hami" AND release:"Baran"');
  assert.equal(url.searchParams.get('fmt'), 'json');
  assert.equal(url.searchParams.get('limit'), '1');
});

test('buildMusicBrainzUrl supports a barcode-only lookup', () => {
  const url = new URL(buildMusicBrainzUrl({ barcode: '1234567890123' }));
  assert.equal(url.searchParams.get('query'), 'barcode:1234567890123');
});

test('buildMusicBrainzUrl escapes every Lucene special in artist/title/barcode', () => {
  const url = new URL(buildMusicBrainzUrl({
    artist: 'A+B (feat "X")',
    title: 'T*?',
    barcode: '1|2&3',
  }));
  assert.equal(
    url.searchParams.get('query'),
    'artist:"A\\+B \\(feat \\"X\\"\\)" AND release:"T\\*\\?" AND barcode:1\\|2\\&3',
  );
  // The doubled operators and the path separator must be escaped too, so a
  // crafted query cannot add clauses or change the requested resource.
  const escaped = new URL(buildMusicBrainzUrl({ title: 'a && b || c \\ / ~ ! ^ : {} [] -' }));
  assert.equal(
    escaped.searchParams.get('query'),
    'release:"a \\&\\& b \\|\\| c \\\\ \\/ \\~ \\! \\^ \\: \\{\\} \\[\\] \\-"',
  );
});

test('parseMusicBrainzRelease maps artist-credit, date, media and cover art', () => {
  assert.deepEqual(parseMusicBrainzRelease(MB_RELEASE), MUSIC_RELEASE);
});

test('parseMusicBrainzRelease unwraps a search response and handles missing fields', () => {
  const minimal = parseMusicBrainzRelease({ releases: [{ id: MBID, title: 'Only Title' }] });
  assert.deepEqual(minimal, {
    mbid: MBID,
    title: 'Only Title',
    artist: 'Unknown Artist',
    releaseDate: null,
    year: null,
    country: null,
    barcode: null,
    trackCount: null,
    format: null,
    coverArtUrl: null,
  });
});

test('parseMusicBrainzRelease requires a UUID-shaped MBID before building a cover URL', () => {
  for (const bad of ['release-uid-1', '../../etc/passwd', 'x', MBID.slice(0, -1)]) {
    assert.equal(
      parseMusicBrainzRelease({ id: bad, title: 'T', 'cover-art-archive': { front: true } }),
      null,
      `unexpected release for ${bad}`,
    );
  }
  // Case is the only flexibility: a real MBID may arrive uppercased.
  assert.equal(parseMusicBrainzRelease({ id: MBID.toUpperCase(), title: 'T' })?.mbid, MBID.toUpperCase());
});

test('parseMusicBrainzRelease returns null for empty or invalid payloads', () => {
  for (const bad of [null, undefined, 42, 'x', {}, { releases: [] }, { releases: 'no' }]) {
    assert.equal(parseMusicBrainzRelease(bad), null, `unexpected release for ${JSON.stringify(bad)}`);
  }
});

test('fetchRelease uses the injected fetch and parses the first result', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = recordingFetch(jsonResponse({ releases: [MB_RELEASE, { id: 'other' }] }), calls);
  const release = await fetchRelease({ artist: 'Hamid Hami', title: 'Baran' }, { fetch: fetchImpl });
  assert.deepEqual(release, MUSIC_RELEASE);
  assert.equal(calls.length, 1);
  assert.ok(new URL(calls[0].url).searchParams.get('query')?.includes('Hamid Hami'));
  const headers = calls[0].init?.headers as Record<string, string> | undefined;
  assert.ok(headers?.['User-Agent'], 'a User-Agent is sent');
});

test('fetchRelease returns null on a non-ok response or empty result set', async () => {
  assert.equal(
    await fetchRelease({ title: 'x' }, { fetch: recordingFetch(jsonResponse({ releases: [MB_RELEASE] }, 503)) }),
    null,
  );
  assert.equal(
    await fetchRelease({ title: 'x' }, { fetch: recordingFetch(jsonResponse({ releases: [] })) }),
    null,
  );
});

test('fetchRelease returns null when the fetch is rejected', async () => {
  const rejected: FetchLike = async () => { throw new Error('DNS failure'); };
  assert.equal(await fetchRelease({ title: 'x' }, { fetch: rejected }), null);
});

test('fetchRelease treats a body over the shared byte budget as not found', async () => {
  const capped = withByteBudget(jsonResponse({ releases: [MB_RELEASE, { title: 'x'.repeat(500) }] }), 32);
  assert.equal(await fetchRelease({ title: 'x' }, { fetch: recordingFetch(capped) }), null);
});

test('withByteBudget enforces the cap while preserving status and headers', async () => {
  const capped = withByteBudget(jsonResponse({ a: 1 }), 4);
  assert.equal(capped.status, 200);
  assert.equal(capped.headers.get('content-type'), 'application/json');
  await assert.rejects(() => capped.json(), ResponseTooLargeError);

  const under = withByteBudget(jsonResponse({ a: 1 }), 64);
  assert.deepEqual(await under.json(), { a: 1 });
});
