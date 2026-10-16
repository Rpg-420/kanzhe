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

  const byId = new Map(THREE.map((t) => [t.id, t]));
  const e2 = new PlayerEngine();
  e2.restore(snap, byId);
  assert.equal(e2.current()?.id, 'b');
  assert.equal(e2.getState().position, 42);
  assert.equal(e2.getState().repeat, 'all');
  assert.equal(e2.getState().playing, true);
});
