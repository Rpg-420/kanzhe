import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  artworkMatches,
  extractAudiusId,
  extractDeezerId,
  extractItunesId,
  extractOgImage,
  extractSpotifyId,
  extractYoutubeId,
  sameArtistName,
} from './cover-recovery';

const base = { source: 'x', sourceId: null, sourceUrl: null, streamUrl: '', title: '', artistName: '' };

test('source identifiers are extracted without guessing unrelated tokens', () => {
  assert.equal(extractAudiusId({ ...base, sourceId: 'audius-audius-WYkM1Ql-1uf6', streamUrl: 'https://discoveryprovider.audius.co/v1/tracks/WYkM1Ql/stream?app_name=kanzhe' }), 'WYkM1Ql');
  assert.equal(extractAudiusId({ ...base, sourceId: '022jXb9', streamUrl: '/api/v1/discover/yt-search-stream?q=test' }), '022jXb9');
  assert.equal(extractYoutubeId({ ...base, sourceId: 'youtub-yt--IkoeehHdME-4jt0', streamUrl: '/api/v1/discover/yt-stream/-1di3E089TA' }), '-1di3E089TA');
  assert.equal(extractItunesId({ ...base, sourceId: 'itunes-chart-1040972132', sourceUrl: null }), '1040972132');
  assert.equal(extractItunesId({ ...base, sourceId: 'spalb-itunes-trk-1167688521', sourceUrl: null }), '1167688521');
  assert.equal(extractDeezerId({ ...base, sourceId: 'deezer-chart-1036586', sourceUrl: null }), '1036586');
  assert.deepEqual(extractSpotifyId({ ...base, sourceId: 'spalb-sp-5boPjvUFK4eAO8bo8stAAU-i4le' }), { kind: 'track', id: '5boPjvUFK4eAO8bo8stAAU' });
  assert.deepEqual(extractSpotifyId({ ...base, sourceId: 'spotif-sp-6sXsKVVxQjSko1R0pC7V3k-8vff' }), { kind: 'track', id: '6sXsKVVxQjSko1R0pC7V3k' });
  assert.equal(extractSpotifyId({ ...base, sourceId: 'spalb-itunes-trk-1167688521' }), null);
});

test('provider artwork is accepted only when title and artist match', () => {
  assert.equal(artworkMatches('New Order', 'Bizarre Love Triangle', 'New Order', 'Bizarre Love Triangle'), true);
  assert.equal(artworkMatches('New Order', 'Bizarre Love Triangle', 'New Order', 'Blue Monday'), false);
  assert.equal(artworkMatches('New Order', 'Bizarre Love Triangle', 'Other Artist', 'Bizarre Love Triangle'), false);
  assert.equal(artworkMatches('حامد نیک‌پور', 'یه شب', 'حامد نیک پور', 'یه شب'), true);
  assert.equal(artworkMatches('Hamid', 'Song 320 kbps', 'Hamid', 'Song'), true);
});

test('og:image is read from either attribute order and rejects relative URLs', () => {
  assert.equal(extractOgImage('<meta content="https://img.example/a.jpg" property="og:image">'), 'https://img.example/a.jpg');
  assert.equal(extractOgImage('<meta property="og:image" content="https://img.example/a.jpg?x=1&amp;y=2">'), 'https://img.example/a.jpg?x=1&y=2');
  assert.equal(extractOgImage('<meta property="og:image" content="/relative.jpg">'), null);
});

test('artist portrait matching does not turn a group into one member', () => {
  assert.equal(sameArtistName('New Order', 'new order'), true);
  assert.equal(sameArtistName('Sattar, Hayedeh', 'Sattar'), false);
  assert.equal(sameArtistName('Sattar, Hayedeh', 'Sattar, Hayedeh'), true);
});
