import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPlayablePodcastEpisodes } from '../src/podcast-queue';

test('podcast queue excludes unverified episodes even when a stream path exists', () => {
  const episodes = [{ id: 'unchecked', playable: false }, { id: 'checked', playable: true }];
  const tracks = [
    { id: 'pod-unchecked', streamUrl: '/api/v1/podcasts/show/unchecked/stream' },
    { id: 'pod-checked', streamUrl: '/api/v1/podcasts/show/checked/stream' },
  ];

  assert.deepEqual(selectPlayablePodcastEpisodes(episodes, tracks).map(({ episode }) => episode.id), ['checked']);
});

test('podcast queue excludes empty URLs, keeps episode order and allows legacy rows', () => {
  const episodes = [
    { id: 'missing', playable: true },
    { id: 'first', playable: true },
    { id: 'legacy', playable: undefined },
    { id: 'blocked', playable: false },
  ];
  const tracks = [
    { id: 'pod-missing', streamUrl: '' },
    { id: 'pod-first', streamUrl: '/first' },
    { id: 'pod-legacy', streamUrl: '/legacy' },
    { id: 'pod-blocked', streamUrl: '/blocked' },
  ];

  assert.deepEqual(selectPlayablePodcastEpisodes(episodes, tracks).map(({ track }) => track.id), ['pod-first', 'pod-legacy']);
});
