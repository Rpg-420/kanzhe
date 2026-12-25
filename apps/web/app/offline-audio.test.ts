import { test } from 'node:test';
import assert from 'node:assert/strict';
import { savedAudio, pinnedSource, offlineQueue } from './offline-audio';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => { store.clear(); },
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
} as Storage;

test('offlineQueue rebuilds playable rows from legacy sparse pins', () => {
  store.set('jm_pins', JSON.stringify([
    { id: 't1', title: 'ترانهٔ اول', url: 'https://kanzhe.ir/api/v1/media/t1' },
  ]));
  const queue = offlineQueue();
  assert.equal(queue.length, 1);
  assert.equal(queue[0]!.id, 't1');
  assert.equal(queue[0]!.title, 'ترانهٔ اول');
  assert.equal(queue[0]!.streamUrl, 'https://kanzhe.ir/api/v1/media/t1');
  assert.equal(queue[0]!.artistName, '');
  assert.equal(queue[0]!.duration, 0);
});

test('offlineQueue keeps complete metadata saved by pinAudio', () => {
  store.set('jm_pins', JSON.stringify([
    {
      id: 't2', title: 'Track Two', url: 'https://kanzhe.ir/api/v1/media/t2',
      artistName: 'Artist', duration: 210, coverUrl: '/cover.jpg',
      track: { id: 't2', title: 'Track Two', artistName: 'Artist', duration: 210, streamUrl: 'https://kanzhe.ir/api/v1/media/t2', coverUrl: '/cover.jpg' },
    },
  ]));
  const [row] = offlineQueue();
  assert.equal(row!.artistName, 'Artist');
  assert.equal(row!.duration, 210);
  assert.equal(row!.coverUrl, '/cover.jpg');
  assert.equal(row!.streamUrl, 'https://kanzhe.ir/api/v1/media/t2');
  assert.equal(pinnedSource('t2'), 'https://kanzhe.ir/api/v1/media/t2');
  assert.equal(pinnedSource('missing'), null);
});

test('savedAudio ignores corrupt entries instead of breaking the queue', () => {
  store.set('jm_pins', JSON.stringify([null, { id: 'x' }, { url: 'u' }, { id: 'ok', title: 'OK', url: 'https://kanzhe.ir/api/v1/media/ok' }]));
  const pins = savedAudio();
  assert.equal(pins.length, 1);
  assert.equal(pins[0]!.id, 'ok');
  store.set('jm_pins', '{not json');
  assert.deepEqual(savedAudio(), []);
  assert.deepEqual(offlineQueue([]), []);
});
