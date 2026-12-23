/**
 * Shared async generation: every account-scoped async job captures a snapshot
 * of (account, API origin) plus a monotonic epoch. Any login/logout/account
 * switch or server-origin change increments the epoch, so a late response or
 * download from the previous identity is discarded instead of landing in the
 * next account's UI/cache.
 */
export interface AsyncGeneration {
  key: string;
  epoch: number;
}

let currentKey = 'anon|';
let epoch = 0;

export function setAsyncIdentity(accountId: string | null, origin: string): void {
  const nextKey = `${accountId ?? ''}|${origin.replace(/\/+$/, '')}`;
  if (nextKey !== currentKey) {
    currentKey = nextKey;
    epoch += 1;
  }
}

export function getAsyncIdentity(): string {
  return currentKey;
}

export function invalidateAsyncGeneration(): void {
  epoch += 1;
}

export function captureAsyncGeneration(): AsyncGeneration {
  return { key: currentKey, epoch };
}

export function isAsyncGenerationCurrent(snapshot: AsyncGeneration): boolean {
  return snapshot.epoch === epoch && snapshot.key === currentKey;
}

/** Test-only reset so unit tests can exercise transitions deterministically. */
export function __resetAsyncGenerationForTests(): void {
  currentKey = 'anon|';
  epoch = 0;
}
