/**
 * The parental PIN gate.
 *
 * The PIN itself lives in the settings store (SecureStore, encrypted at rest by
 * the platform). What is missing without this module is a limit on guesses: a
 * four-digit PIN has 10 000 answers, so an unlimited retry loop makes the lock a
 * formality. Attempts are persisted, so killing the app does not reset them, and
 * a lockout grows each time the limit is hit again.
 */
import * as SecureStore from 'expo-secure-store';
import { getAppSettings, loadAppSettings } from './settings-store';

const ATTEMPTS_KEY = 'jm_kid_pin_attempts_v1';
const MAX_TRIES = 5;
const LOCK_MS = 5 * 60_000;
/** How long a successful PIN entry authorises leaving kid mode. */
export const KID_UNLOCK_TTL_MS = 60_000;

let unlockedAt = 0;

/** True right after a successful PIN entry, so chooseProfile can trust the UI flow. */
export function kidUnlockFresh(now: number = Date.now()): boolean {
  return now - unlockedAt >= 0 && now - unlockedAt < KID_UNLOCK_TTL_MS;
}

export function clearKidUnlock(): void {
  unlockedAt = 0;
}

interface AttemptState { count: number; until: number }

async function readState(): Promise<AttemptState> {
  try {
    const raw = await SecureStore.getItemAsync(ATTEMPTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<AttemptState>) : null;
    return { count: Number(parsed?.count) || 0, until: Number(parsed?.until) || 0 };
  } catch {
    return { count: 0, until: 0 };
  }
}

async function writeState(state: AttemptState): Promise<void> {
  await SecureStore.setItemAsync(ATTEMPTS_KEY, JSON.stringify(state)).catch(() => undefined);
}

export type KidPinResult =
  | { ok: true }
  | { ok: false; left?: number; lockedForMs?: number };

/** Still locked out? Used to render the field as disabled before any attempt. */
export async function kidPinLockRemainingMs(): Promise<number> {
  const state = await readState();
  return Math.max(0, state.until - Date.now());
}

/**
 * Check a PIN entry against the stored one.
 *
 * No PIN configured means the gate is open (`ok: true`): kid mode without a PIN
 * is a UI preference, not a lock.
 */
export async function verifyKidPin(input: string): Promise<KidPinResult> {
  // The cached settings may still be defaults on a cold start: load the
  // persisted PIN before deciding the gate is open.
  await loadAppSettings();
  const pin = getAppSettings().kidPin;
  if (!pin) return { ok: true };
  const state = await readState();
  const now = Date.now();
  if (state.until > now) return { ok: false, lockedForMs: state.until - now };
  if (input === pin) {
    await writeState({ count: 0, until: 0 });
    unlockedAt = now;
    return { ok: true };
  }
  const count = state.count + 1;
  if (count >= MAX_TRIES) {
    // 5 minutes after the fifth miss, doubling for every further batch.
    const rounds = Math.floor(count / MAX_TRIES);
    const until = now + LOCK_MS * 2 ** (rounds - 1);
    await writeState({ count: 0, until });
    return { ok: false, lockedForMs: until - now };
  }
  await writeState({ count, until: 0 });
  return { ok: false, left: MAX_TRIES - count };
}
