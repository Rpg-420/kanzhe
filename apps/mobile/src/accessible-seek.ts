/** Screen-reader seeks use media time (not visual RTL direction). */
export function accessibleSeekSeconds(action: string, positionMs: number, durationMs: number): number | null {
  if (!Number.isFinite(positionMs) || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  if (action !== 'increment' && action !== 'decrement') return null;
  return Math.max(0, Math.min(durationMs, positionMs + (action === 'increment' ? 10_000 : -10_000))) / 1000;
}
