import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMusicBrainzSearch } from './archive-transparency';

test('parseMusicBrainzSearch maps recording, year, isrc and cover art', () => {
  const rows = parseMusicBrainzSearch({ recordings: [{
    id: 'rec-1', score: 97, title: 'Asal',
    'artist-credit': [{ name: 'Ebi' }],
    releases: [{ id: 'rel-1', title: 'Asal', date: '2015-06-01' }],
    isrcs: ['IRABC1500001'],
  }] });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    score: 97, recordingId: 'rec-1', title: 'Asal', artist: 'Ebi', release: 'Asal', releaseId: 'rel-1',
    year: 2015, isrc: 'IRABC1500001', coverUrl: 'https://coverartarchive.org/release/rel-1/front-500',
  });
  assert.deepEqual(parseMusicBrainzSearch({}), []);
});
