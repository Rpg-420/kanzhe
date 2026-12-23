import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlayerEngine, type EngineTrack } from './player-engine';

const T = (id: string): EngineTrack => ({ id, streamUrl: `/api/v1/media/${id}`, duration: 100 });
const THREE = [T('a'), T('b'), T('c')];
const FOUR = [T('a'), T('b'), T('c'), T('d')];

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

test('adopt takes the service track without resetting its position', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(0);
  e.adopt(2, 42.5, true);
  const st = e.getState();
  assert.equal(e.current()?.id, 'c');
  assert.equal(st.position, 42.5);
  assert.equal(st.playing, true);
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

test('shuffle pushes recently heard tracks to the tail of the next pass', () => {
  const six = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, streamUrl: '', duration: 1 }));
  const e = new PlayerEngine({ queue: six });
  e.playAt(0);
  e.playAt(1);
  e.playAt(2); // current t2, recent t2/t1/t0
  e.setShuffle(true);
  const upcoming: string[] = [];
  for (let i = 0; i < 3; i += 1) { e.next(); upcoming.push(e.current()!.id); }
  assert.deepEqual(new Set(upcoming).size, 3);
  for (const id of upcoming) assert.ok(!['t0', 't1'].includes(id), `${id} should wait until the tail`);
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

test('sequential next follows an explicitly reordered queue', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.play();
  e.setPosition(12);
  e.move(2, 1);
  assert.equal(e.current()?.id, 'a');
  assert.equal(e.getState().position, 12);
  assert.equal(e.peekNext()?.id, 'c');
  e.next();
  assert.equal(e.current()?.id, 'c');
  e.next();
  assert.equal(e.current()?.id, 'b');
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

test('removeAt before the current track in a longer queue keeps it current', () => {
  // With three tracks the old code survived by clamping `pos`; the off-by-one
  // only surfaced from four entries on, where it advanced to the neighbour.
  const e = new PlayerEngine();
  e.setQueue(FOUR);
  e.select(2); // c
  e.removeAt(0);
  assert.deepEqual(e.getState().queue.map((t) => t.id), ['b', 'c', 'd']);
  assert.equal(e.current()?.id, 'c');
});

test('removing any other entry of a shuffled queue never changes the current track', () => {
  for (const drop of [0, 1, 3]) {
    const e = new PlayerEngine();
    e.setQueue(FOUR);
    e.setShuffle(true);
    e.select(2); // c — its position in the play order is randomized
    e.removeAt(drop);
    assert.equal(e.current()?.id, 'c', `removing index ${drop} kept c current`);
    assert.equal(e.getState().queue.length, 3);
  }
});

test('insertNext plays the new track right after the current one', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(1); // b
  assert.equal(e.insertNext(T('x')), true);
  assert.equal(e.current()?.id, 'b', 'the current track keeps playing');
  e.next();
  assert.equal(e.current()?.id, 'x');
  e.next();
  assert.equal(e.current()?.id, 'c', 'the rest of the queue is untouched');
});

test('insertNext on an empty queue starts it', () => {
  const e = new PlayerEngine();
  e.insertNext(T('a'));
  assert.equal(e.current()?.id, 'a');
  assert.equal(e.getState().index, 0);
});

test('enqueue appends without moving the current track', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  e.select(0); // a
  assert.equal(e.enqueue(T('z')), true);
  assert.equal(e.current()?.id, 'a');
  assert.deepEqual(e.getState().queue.map((t) => t.id), ['a', 'b', 'c', 'z']);
  e.select(3);
  assert.equal(e.current()?.id, 'z');
});

test('a track already in the queue is not added twice', () => {
  const e = new PlayerEngine();
  e.setQueue(THREE);
  assert.equal(e.insertNext(T('b')), false);
  assert.equal(e.enqueue(T('c')), false);
  assert.equal(e.getState().queue.length, 3);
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

test('reorder and removal allocate a new queue array, a position tick does not', () => {
  // The web player memoises on `state.queue` identity to decide whether the
  // queue panel must re-render; an in-place splice would mutate the array every
  // consumer already holds and the rows would never move on screen.
  const e = new PlayerEngine();
  e.setQueue(THREE);
  const before = e.getState().queue;

  e.setPosition(12); // a playhead tick must not look like a structural change
  assert.equal(e.getState().queue, before);

  e.move(0, 2);
  const moved = e.getState().queue;
  assert.notEqual(moved, before);
  assert.deepEqual(moved.map((x) => x.id), ['b', 'c', 'a']);

  e.removeAt(0);
  const removed = e.getState().queue;
  assert.notEqual(removed, moved);
  assert.deepEqual(removed.map((x) => x.id), ['c', 'a']);
});
