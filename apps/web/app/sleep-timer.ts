'use client';

import { useCallback, useSyncExternalStore } from 'react';

export interface SleepSnapshot {
  minutes: number;
  endsAt: number | null;
}

type SetSleepMinutes = (value: number | ((previous: number) => number)) => void;
type TimerApi = {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const defaultTimers: TimerApi = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface SleepTimerController {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => SleepSnapshot;
  setMinutes: SetSleepMinutes;
  setOnFire: (callback: () => void) => void;
}

/**
 * A single page-wide sleep timer. It intentionally survives unmounting the home
 * view: navigating to an album must not cancel a timer armed before leaving.
 */
export function createSleepTimer(timers: TimerApi = defaultTimers): SleepTimerController {
  let state: SleepSnapshot = { minutes: 0, endsAt: null };
  let handle: unknown = null;
  let onFire = () => {};
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const cancel = () => {
    if (handle !== null) timers.clearTimeout(handle);
    handle = null;
  };
  const fire = () => {
    handle = null;
    state = { minutes: 0, endsAt: null };
    onFire();
    emit();
  };
  const setMinutes: SetSleepMinutes = (value) => {
    const current = state.minutes;
    const raw = typeof value === 'function' ? value(current) : value;
    const minutes = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
    cancel();
    state = minutes > 0 ? { minutes, endsAt: timers.now() + minutes * 60_000 } : { minutes: 0, endsAt: null };
    if (minutes > 0) handle = timers.setTimeout(fire, minutes * 60_000);
    emit();
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => state,
    setMinutes,
    setOnFire: (callback) => { onFire = callback; },
  };
}

const sharedTimer = createSleepTimer();
const SERVER_SNAPSHOT: SleepSnapshot = { minutes: 0, endsAt: null };

export function useSleepTimer(onStop: () => void): {
  sleepMinutes: number;
  setSleepMinutes: SetSleepMinutes;
  sleepEndsAt: number | null;
} {
  sharedTimer.setOnFire(onStop);
  const subscribe = useCallback((listener: () => void) => sharedTimer.subscribe(listener), []);
  const snapshot = useSyncExternalStore(subscribe, sharedTimer.snapshot, () => SERVER_SNAPSHOT);
  return { sleepMinutes: snapshot.minutes, setSleepMinutes: sharedTimer.setMinutes, sleepEndsAt: snapshot.endsAt };
}
