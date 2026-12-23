import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSleepTimer } from './sleep-timer';

test('sleep timer survives an unsubscribed view and fires the latched player callback', () => {
  let now = 10_000;
  const scheduled: Array<{ callback: () => void; ms: number }> = [];
  let cleared = 0;
  let fired = 0;
  const timer = createSleepTimer({
    now: () => now,
    setTimeout: (callback, ms) => { scheduled.push({ callback, ms }); return scheduled.length; },
    clearTimeout: () => { cleared += 1; },
  });
  let notifications = 0;
  const unsubscribe = timer.subscribe(() => { notifications += 1; });
  timer.setOnFire(() => { fired += 1; });
  timer.setMinutes(15);
  assert.deepEqual(timer.snapshot(), { minutes: 15, endsAt: 10_000 + 15 * 60_000 });
  assert.equal(scheduled[0]?.ms, 15 * 60_000);

  // Navigate away: the home view unmounts and drops its subscription. The
  // timer must stay armed rather than being cancelled by effect cleanup.
  unsubscribe();
  assert.equal(cleared, 0);
  now = 10_000 + 5 * 60_000;
  scheduled[0]?.callback();
  assert.equal(fired, 1);
  assert.deepEqual(timer.snapshot(), { minutes: 0, endsAt: null });
  assert.equal(notifications, 1);
});

test('changing or clearing sleep time cancels the previous alarm', () => {
  let cleared = 0;
  let lastMs = 0;
  const timer = createSleepTimer({
    now: () => 1000,
    setTimeout: (_callback, ms) => { lastMs = ms; return 1; },
    clearTimeout: () => { cleared += 1; },
  });
  timer.setMinutes(1);
  timer.setMinutes(3);
  assert.equal(cleared, 1);
  assert.equal(lastMs, 180_000);
  assert.equal(timer.snapshot().endsAt, 1000 + 180_000);
  timer.setMinutes(0);
  assert.deepEqual(timer.snapshot(), { minutes: 0, endsAt: null });
  timer.setMinutes(-4);
  assert.deepEqual(timer.snapshot(), { minutes: 0, endsAt: null });
});
