/**
 * Retry primitives shared by the download queue and outbound webhooks.
 *
 * Kept in its own module so `webhooks.ts` and `downloads.ts` can both use the
 * backoff without importing each other (the latter already calls the former to
 * dispatch events — a cycle ESM survives but that we'd rather not lean on).
 */

/** Exponential backoff (2^n minutes), capped at 24h. */
export function backoffFor(attempts: number): Date {
  const minutes = Math.min(24 * 60, 2 ** Math.max(1, Math.min(attempts, 10)));
  return new Date(Date.now() + minutes * 60_000);
}

/** After this many failed attempts a webhook delivery stops being retried. */
export const MAX_DELIVERY_ATTEMPTS = 6;
