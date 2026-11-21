import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAPLESS_MAX_LOOKAHEAD, gaplessEviction, gaplessPlan, type GaplessRetention } from './gapless';

test('a clean handover starts at the end from the top of the next track', () => {
  assert.deepEqual(gaplessPlan(10, 180, 0.1), { scheduleAt: 10, offset: 0 });
  assert.deepEqual(gaplessPlan(0, 180, 0.1), { scheduleAt: 0, offset: 0 });
  assert.deepEqual(gaplessPlan(4, 180, 4), { scheduleAt: 4, offset: 0 });
});

test('no next track or an invalid duration yields no plan', () => {
  assert.equal(gaplessPlan(5, 0, 0.1), null);
  assert.equal(gaplessPlan(5, -3, 0.1), null);
  assert.equal(gaplessPlan(5, Number.NaN, 0.1), null);
  assert.equal(gaplessPlan(5, Number.POSITIVE_INFINITY, 0.1), null);
  assert.equal(gaplessPlan(Number.NaN, 180, 0.1), null);
  assert.equal(gaplessPlan(Number.NEGATIVE_INFINITY, 180, 0.1), null);
});

test('inside the lookahead window the source starts now', () => {
  assert.deepEqual(gaplessPlan(0.03, 180, 0.1), { scheduleAt: 0, offset: 0 });
  // With no lookahead requirement the exact end is still used.
  assert.deepEqual(gaplessPlan(0.03, 180, 0), { scheduleAt: 0.03, offset: 0 });
});

test('a late join skips exactly the elapsed audio', () => {
  assert.deepEqual(gaplessPlan(-2, 180, 0.1), { scheduleAt: 0, offset: 2 });
  assert.deepEqual(gaplessPlan(-0.005, 180, 0.1), { scheduleAt: 0, offset: 0.005 });
});

test('short tracks clamp the offset and can rule out a plan entirely', () => {
  // The lateness is never allowed past the end of the next buffer.
  assert.deepEqual(gaplessPlan(-1, 2.5, 0.1), { scheduleAt: 0, offset: 1 });
  assert.equal(gaplessPlan(-2, 2, 0.1), null); // the whole track is already over
  assert.equal(gaplessPlan(-5, 1, 0.1), null);
  // A tiny next track still admits a clean handover when it is in time.
  assert.deepEqual(gaplessPlan(0.5, 0.25, 0), { scheduleAt: 0.5, offset: 0 });
});

test('lookahead is bounded: negative/NaN ignored, huge values capped', () => {
  assert.deepEqual(gaplessPlan(5, 180, -3), { scheduleAt: 5, offset: 0 });
  assert.deepEqual(gaplessPlan(5, 180, Number.NaN), { scheduleAt: 5, offset: 0 });
  assert.deepEqual(gaplessPlan(5, 180, Number.POSITIVE_INFINITY), { scheduleAt: 5, offset: 0 });
  // Capped to GAPLESS_MAX_LOOKAHEAD: a 40s end is still outside a 30s lead.
  assert.deepEqual(gaplessPlan(40, 180, 1e6), { scheduleAt: 40, offset: 0 });
  // Capped again by the next track's own length.
  assert.deepEqual(gaplessPlan(5, 2, 100), { scheduleAt: 5, offset: 0 });
  assert.equal(GAPLESS_MAX_LOOKAHEAD, 30);
});

const noRetention: GaplessRetention = { active: null, armed: null, resume: null, candidate: null };
const retaining = (part: Partial<GaplessRetention> = {}): GaplessRetention => ({ ...noRetention, ...part });

test('eviction keeps the window while the cache is inside its limit', () => {
  assert.deepEqual(gaplessEviction(['a'], retaining({ active: 'a' }), 2), []);
  assert.deepEqual(gaplessEviction(['a', 'b'], retaining({ active: 'a', candidate: 'b' }), 2), []);
});

test('eviction drops the oldest buffers outside the preload window', () => {
  const cached = ['old1', 'old2', 'active', 'candidate'];
  const keep = retaining({ active: 'active', candidate: 'candidate' });
  // Limit 2 leaves no spare slot: both stale buffers go.
  assert.deepEqual(gaplessEviction(cached, keep, 2), ['old1', 'old2']);
  // One spare slot keeps the newest stale buffer only.
  assert.deepEqual(gaplessEviction(cached, keep, 3), ['old1']);
});

test('eviction never drops a pinned buffer, even past the soft limit', () => {
  const cached = ['armed', 'resume', 'active', 'candidate'];
  const keep = retaining({ active: 'active', armed: 'armed', resume: 'resume', candidate: 'candidate' });
  assert.deepEqual(gaplessEviction(cached, keep, 2), []);
  assert.deepEqual(gaplessEviction(cached, keep, 0), []);
});

test('eviction de-duplicates keys and tolerates empty caches and bad limits', () => {
  assert.deepEqual(gaplessEviction([], retaining({ candidate: 'x' }), 2), []);
  // Repeated 'a' counts once: of three distinct stale keys, limit 1 keeps one.
  assert.deepEqual(gaplessEviction(['a', 'a', 'b', 'c'], noRetention, 1), ['a', 'b']);
  assert.deepEqual(gaplessEviction(['a', 'b'], noRetention, 0), ['a', 'b']);
  assert.deepEqual(gaplessEviction(['a', 'b'], noRetention, -1), ['a', 'b']);
  assert.deepEqual(gaplessEviction(['a', 'b'], noRetention, Number.NaN), ['a', 'b']);
  assert.deepEqual(gaplessEviction(['a', 'b'], retaining({ active: 'b' }), 0), ['a']);
});
