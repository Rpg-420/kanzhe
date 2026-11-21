import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CircuitBreakerRegistry } from '@jamiomusic/sourcer';
import {
  runSourceWithBreaker,
  sourceBreakers,
  sourceBreakerBoard,
  resetSourceBreaker,
  type SourceRunOutcome,
} from './index';

/** Controllable millisecond clock — advance() moves the breaker's notion of time. */
function fakeClock(start = 0) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => { now += ms; },
  };
}

function outcome(status: string, seen = 1, saved = 1): SourceRunOutcome {
  return { seen, saved, ledgerId: `ledger-${status}`, status };
}

test('a successful run is returned unchanged and keeps the breaker closed', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 2, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  const run = async () => { calls += 1; return outcome('COMPLETED'); };

  const res = await runSourceWithBreaker(registry, run, 'nex1music');

  assert.equal(res.blocked, false);
  assert.equal(res.saved, 1);
  assert.equal(res.ledgerId, 'ledger-COMPLETED');
  assert.equal(calls, 1);
  assert.equal(registry.for('nex1music').state(), 'closed');
});

test('PARTIAL is not a breaker failure', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  await runSourceWithBreaker(registry, async () => outcome('PARTIAL', 5, 2), 'partial');
  assert.equal(registry.for('partial').state(), 'closed');
});

test('consecutive FAILED runs trip the breaker open, then calls are refused honestly', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 2, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  const run = async () => { calls += 1; return outcome('FAILED', 1, 0); };

  await runSourceWithBreaker(registry, run, 'radiojavan');
  assert.equal(registry.for('radiojavan').state(), 'closed'); // 1 < threshold 2
  await runSourceWithBreaker(registry, run, 'radiojavan');
  assert.equal(registry.for('radiojavan').state(), 'open');

  const blocked = await runSourceWithBreaker(registry, run, 'radiojavan');
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.reason, 'circuit-open');
  assert.equal(blocked.status, 'CIRCUIT_OPEN');
  assert.equal(blocked.seen, 0);
  assert.equal(blocked.saved, 0);
  assert.equal(blocked.ledgerId, '');
  assert.ok(blocked.retryAfterMs > 0);
  assert.match(blocked.message, /مدار باز/);
  assert.equal(calls, 2, 'the fake run must not be called while open');
});

test('a thrown run error is recorded as a failure and rethrown unchanged', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  const run = async () => { throw new Error('listing page unreachable'); };

  await assert.rejects(() => runSourceWithBreaker(registry, run, 'irmusic'), /listing page unreachable/);
  assert.equal(registry.for('irmusic').state(), 'open');
});

test('after cooldown one half-open probe is admitted and a success closes the breaker', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  await runSourceWithBreaker(registry, async () => { calls += 1; return outcome('FAILED'); }, 'nex1');
  assert.equal(registry.for('nex1').state(), 'open');

  clock.advance(1_000);
  const res = await runSourceWithBreaker(registry, async () => { calls += 1; return outcome('COMPLETED'); }, 'nex1');

  assert.equal(res.blocked, false);
  assert.equal(calls, 2);
  assert.equal(registry.for('nex1').state(), 'closed');
});

test('a failed half-open probe reopens with a fresh cooldown', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  const fail = async () => outcome('FAILED');

  await runSourceWithBreaker(registry, fail, 'rj');
  clock.advance(1_000);
  assert.equal(registry.for('rj').state(), 'half-open');

  await runSourceWithBreaker(registry, fail, 'rj');
  assert.equal(registry.for('rj').state(), 'open');

  clock.advance(500);
  const blocked = await runSourceWithBreaker(registry, fail, 'rj');
  assert.equal(blocked.blocked, true);
  assert.ok(blocked.retryAfterMs > 0, 'a failed probe restarts the cooldown');
});

test('only one probe is admitted while a half-open run is in flight', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  await runSourceWithBreaker(registry, async () => outcome('FAILED'), 'x');
  clock.advance(1_000);

  let release!: (value: SourceRunOutcome) => void;
  const gate = new Promise<SourceRunOutcome>((resolve) => { release = resolve; });
  const first = runSourceWithBreaker(registry, async () => gate, 'x');
  const second = await runSourceWithBreaker(registry, async () => outcome('COMPLETED'), 'x');

  assert.equal(second.blocked, true, 'concurrent caller is refused during the probe');
  release(outcome('COMPLETED'));
  assert.equal((await first).blocked, false);
  assert.equal(registry.for('x').state(), 'closed');
});

test('breakers are independent per key', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 10_000, now: clock.now });
  await runSourceWithBreaker(registry, async () => outcome('FAILED'), 'a');
  assert.equal(registry.for('a').state(), 'open');
  assert.equal(registry.for('b').state(), 'closed');
  assert.deepEqual(registry.snapshot(), {
    a: { state: 'open', failures: 1 },
    b: { state: 'closed', failures: 0 },
  });
});

test('the admin board exposes state and reset clears one breaker', async () => {
  const key = `admin-board-${Date.now()}`;
  const breaker = sourceBreakers.for(key);
  breaker.recordFailure();
  breaker.recordFailure();
  breaker.recordFailure(); // module registry threshold is 3

  assert.equal(sourceBreakerBoard()[key].state, 'open');
  assert.equal(resetSourceBreaker(key), true);
  assert.equal(sourceBreakerBoard()[key].state, 'closed');
  assert.equal(sourceBreakerBoard()[key].failures, 0);
  assert.equal(resetSourceBreaker('never-seen-key'), false, 'unknown key is not silently reset');
  sourceBreakers.reset(key); // leave no residue for other tests
});
