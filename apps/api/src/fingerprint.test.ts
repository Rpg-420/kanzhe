import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAcoustIdResponse } from './fingerprint';

test('parseAcoustIdResponse extracts canonical recording metadata', () => {
  const match = parseAcoustIdResponse({
    status: 'ok',
    results: [
      {
        id: 'acoustid-uuid-123',
        score: 0.94,
        recordings: [
          {
            title: 'Taghdir',
            artists: [{ name: 'Shadmehr Aghili' }],
            releasegroups: [{ title: 'Taghdir' }],
          },
        ],
      },
    ],
  });
  assert.deepEqual(match, {
    acoustidId: 'acoustid-uuid-123',
    score: 0.94,
    title: 'Taghdir',
    artist: 'Shadmehr Aghili',
    album: 'Taghdir',
  });
});

test('parseAcoustIdResponse rejects low-confidence matches', () => {
  const match = parseAcoustIdResponse({
    status: 'ok',
    results: [{ id: 'weak-1', score: 0.31, recordings: [] }],
  });
  assert.equal(match, null);
});
