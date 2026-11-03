import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlayerEngine, type EngineTrack } from './player-engine';

const T = (id: string): EngineTrack => ({ id, streamUrl: `/api/v1/media/${id}`, duration: 100 });
const THREE = [T('a'), T('b'), T('c')];

test('setQueue starts at the first track', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  assert.equal(e.current()?.id, 'a');
  assert.equal(e.getState().index, 0);
});

test('setQueue honours startIndex (clicking a row deep in the list)', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE, 2);
  assert.equal(e.current()?.id, 'c');
  assert.equal(e.getState().index, 2);
  e.next(); // c is last, repeat off ⇒ stays put
  assert.equal(e.current()?.id, 'c');
});

test('setQueue with shuffle keeps the requested track and then visits the rest', () => {
  const e = new PlayerEngine();
  e.setShuffle(true);
  e.setQueue(THREE, 1);
  assert.equal(e.current()?.id, 'b');
  const seen = new Set([e.current()!.id]);
  e.next(); seen.add(e.current()!.id);
  e.next(); seen.add(e.current()!.id);
  assert.equal(seen.size, 3);
});

test('next advances and stops at the end when repeat is off', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.next(); assert.equal(e.current()?.id, 'b');
  e.next(); assert.equal(e.current()?.id, 'c');
  e.next(); // end, no repeat
  assert.equal(e.current()?.id, 'c');
  assert.equal(e.getState().playing, false);
});

test('repeat=all wraps from the last track to the first', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.setRepeat('all');
  e.next(); e.next(); e.next();
  assert.equal(e.current()?.id, 'a');
  assert.equal(e.getState().position, 0);
});

test('repeat=one replays the same track only when it ended naturally', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.setRepeat('one');
  e.next(true); // ended naturally
  assert.equal(e.current()?.id, 'a');
  e.next(); // manual skip still advances
  assert.equal(e.current()?.id, 'b');
});

test('prev steps back and clamps at the first track', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.next();
  e.prev(); assert.equal(e.current()?.id, 'a');
  e.prev(); assert.equal(e.current()?.id, 'a');
});

test('select jumps to a queue index', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(2);
  assert.equal(e.current()?.id, 'c');
});

test('shuffle keeps the selected track and next() never repeats within one pass', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.setShuffle(true);
  const seen = new Set([e.current()!.id]);
  e.next(); seen.add(e.current()!.id);
  e.next(); seen.add(e.current()!.id);
  assert.equal(seen.size, 3); // all three visited once
});

test('turning shuffle off keeps the current track instead of jumping to queue[0]', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.playAt(2); // c
  e.setShuffle(true);
  assert.equal(e.current()?.id, 'c');
  e.setShuffle(false);
  assert.equal(e.current()?.id, 'c');
  assert.equal(e.getState().index, 2);
});

test('subscription fires with the new state', () => {
  const e = new PlayerEngine();
  const states: string[] = [];
  const off = e.subscribe((s) => states.push(s.playing ? 'play' : 'pause'));
  e.setQueue(THREE);
  e.play();
  e.pause();
  off();
  e.play();
  assert.deepEqual(states, ['pause', 'play', 'pause']); // setQueue, play, pause — not after off()
});

test('playAt selects and starts a queue entry in one step', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.playAt(1);
  assert.equal(e.current()?.id, 'b');
  assert.equal(e.getState().playing, true);
  assert.equal(e.getState().position, 0);
});

test('move reorders the queue and keeps the current track playing', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(1); // b
  e.move(0, 2); // a b c → b c a
  assert.deepEqual(e.getState().queue.map((t) => t.id), ['b', 'c', 'a']);
  assert.equal(e.current()?.id, 'b');
  assert.equal(e.getState().index, 0);
  assert.equal(e.getState().position, 0);
});

test('move respects the shuffle order and never drops a track', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.setShuffle(true);
  e.move(2, 0);
  const state = e.getState();
  assert.deepEqual([...state.queue.map((t) => t.id)].sort(), ['a', 'b', 'c']);
  assert.equal(new Set(state.queue.map((t) => t.id)).size, 3);
});

test('removeAt before the current track keeps it current', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(2); // c
  e.removeAt(0);
  assert.deepEqual(e.getState().queue.map((t) => t.id), ['b', 'c']);
  assert.equal(e.current()?.id, 'c');
});

test('removeAt of the current track advances to the next entry', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(1); // b
  e.play();
  e.removeAt(1);
  assert.deepEqual(e.getState().queue.map((t) => t.id), ['a', 'c']);
  assert.equal(e.current()?.id, 'c');
  assert.equal(e.getState().playing, true);
  assert.equal(e.getState().position, 0);
});

test('removeAt of the last track stops playback', () => {
  const e = new PlayerEngine();
  e.setQueue([T('a')]);
  e.play();
  e.removeAt(0);
  assert.equal(e.getState().queue.length, 0);
  assert.equal(e.getState().index, -1);
  assert.equal(e.getState().playing, false);
});

test('snapshot/restore round-trips track, position and mode', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(1);
  e.setPosition(42);
  e.setRepeat('all');
  e.play();

  const snap = e.snapshot();
  assert.equal(snap.trackId, 'b');
  assert.equal(snap.position, 42);
  assert.deepEqual(snap.queueIds, ['a', 'b', 'c']);

  const byId = new Map(THREE.map((t) => [t.id, t]));
  const e2 = new PlayerEngine();
  e2.restore(snap, byId);
  assert.equal(e2.current()?.id, 'b');
  assert.equal(e2.getState().position, 42);
  assert.equal(e2.getState().repeat, 'all');
  assert.equal(e2.getState().playing, true);
  assert.deepEqual(e2.getState().queue.map((t) => t.id), ['a', 'b', 'c']);
});

test('peekNext predicts next() all the way through a queue', () => {
  for (const repeat of ['off', 'all'] as const) {
    const e = new PlayerEngine();
    e.setQueue(THREE);
    e.setRepeat(repeat);
    e.play();
    for (let step = 0; step < 4; step += 1) {
      const predicted = e.peekNext(true);
      const last = e.current()?.id;
      e.next(true);
      if (predicted === null) {
        // Nothing follows: next() stops instead of selecting a track.
        assert.equal(e.getState().playing, false, `${repeat} step ${step}`);
        assert.equal(e.current()?.id, last, `${repeat} step ${step}`);
        break;
      }
      assert.equal(e.current()?.id, predicted.id, `${repeat} step ${step}`);
    }
  }
});

test('peekNext returns null when the queue really is over', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.setRepeat('off');
  e.setQueue(THREE, 2);
  assert.equal(e.peekNext(true), null);
  assert.equal(e.getState().playing, false);
  assert.equal(new PlayerEngine().peekNext(true), null);
});

test('repeat one restarts in place, so there is nothing to preload', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.setRepeat('one');
  assert.equal(e.peekNext(true), null);
  // A manual skip still moves on — repeat one only binds the natural end.
  assert.equal(e.peekNext(false)?.id, 'b');
});

test('peekNext follows the shuffled order, not the queue order', () => {
  const e = new PlayerEngine();
  e.setShuffle(true);
  e.setQueue(THREE);
  const predicted = e.peekNext(true)?.id;
  e.next(true);
  assert.equal(e.current()?.id, predicted);
});
