import assert from 'node:assert/strict';
import test from 'node:test';
import Module from 'node:module';

// Exercise the real adapter without loading React Native's device-only runtime.
const calls: Array<{ kind: string; payload?: unknown }> = [];
let state = { trackId: 'a', positionMs: 1300, durationMs: 9000, playing: true, playWhenReady: true, buffering: false, ended: false, stopAfterTriggered: false };
const bridge = {
  audioPlay: async () => { calls.push({ kind: 'legacy' }); return true; },
  audioPlayQueue: async (payload: string) => { calls.push({ kind: 'queue', payload: JSON.parse(payload) }); return true; },
  audioUpdateQueue: async (payload: string) => { calls.push({ kind: 'update', payload: JSON.parse(payload) }); return true; },
  audioCurrentTrackId: async () => state.trackId,
  audioEnded: async () => state.ended,
  audioState: async () => JSON.stringify(state),
};
const loader = Module as unknown as { _load: (name: string, ...args: unknown[]) => unknown };
const original = loader._load;
loader._load = function (name, ...args) {
  return name === 'react-native' ? { NativeModules: { KanzheMedia: bridge }, Platform: { OS: 'android' } } : original.call(this, name, ...args);
};
// Mocking the device-only native runtime requires a CommonJS load after the hook.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const adapter = require('../src/nativeAudio') as typeof import('../src/nativeAudio');
loader._load = original;
const queue = { items: [{ id: 'b', uri: 'https://api.example/b', title: 'B', artist: 'Artist', artwork: null }], index: 0,
  repeat: 'off' as const, shuffle: false, stopAfterTrack: false, apiOrigin: 'https://api.example', headers: { Authorization: 'Bearer fixture' } };
const options = { uri: queue.items[0].uri, title: 'B', artist: 'Artist', artwork: null, positionMs: 0, shouldPlay: true, trackId: 'b', queue };

test('real adapter sends a complete queue and native transition in an atomic poll', async () => {
  calls.length = 0;
  const deck = await adapter.createNativeDeck(options);
  assert.ok(deck);
  try {
    assert.equal(calls[0].kind, 'queue');
    assert.deepEqual(calls[0].payload, queue);
    const status = new Promise<import('../src/nativeAudio').NativeDeckStatus>((resolve) => deck.setOnPlaybackStatusUpdate(resolve));
    state = { ...state, trackId: 'b', positionMs: 2400, playing: false, playWhenReady: false };
    const result = await status;
    assert.equal(result.nativeState?.trackId, 'b');
    assert.equal(result.nativeState?.playWhenReady, false);
    assert.equal(result.positionMillis, 2400);
    assert.equal(result.didJustFinish, false);
  } finally { await deck.unloadAsync(); }
});

test('same-track adoption updates timeline without sending another PLAY', async () => {
  calls.length = 0;
  state = { ...state, trackId: 'b' };
  const deck = await adapter.createNativeDeck(options);
  assert.ok(deck);
  try { assert.deepEqual(calls.map((call) => call.kind), ['update']); }
  finally { await deck.unloadAsync(); }
});

test('superseded load is checked after native identity awaits, before handoff', async () => {
  calls.length = 0;
  let checks = 0;
  const deck = await adapter.createNativeDeck({ ...options, isCurrent: () => ++checks === 1 });
  assert.equal(deck, null);
  assert.deepEqual(calls, []);
});
