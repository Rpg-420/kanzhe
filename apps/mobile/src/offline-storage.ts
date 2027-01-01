export interface StorageSize {
  value: number;
  unit: 'B' | 'KB' | 'MB' | 'GB';
}

/** Split a byte count into a compact unit for the offline storage card. */
export function splitStorage(bytes: number): StorageSize {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return { value: Math.round(safe), unit: 'B' };
  const units: StorageSize['unit'][] = ['KB', 'MB', 'GB'];
  let value = safe / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return { value: Number(value.toFixed(value >= 100 ? 0 : 1)), unit: units[unit] };
}

/** Total bytes actually stored on-device for offline audio. */
export function sumOfflineBytes(directSizes: number[], pinBytes: number): number {
  const direct = directSizes.reduce((sum, value) => sum + (Number.isFinite(value) && value > 0 ? value : 0), 0);
  return direct + (Number.isFinite(pinBytes) && pinBytes > 0 ? pinBytes : 0);
}

/** Share of the device's reported writable space currently used by offline audio. */
export function storageRatio(usedBytes: number, freeBytes: number | null): number {
  if (freeBytes === null || !Number.isFinite(freeBytes) || freeBytes < 0) return 0;
  const used = Number.isFinite(usedBytes) && usedBytes > 0 ? usedBytes : 0;
  const total = used + freeBytes;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, (used / total) * 100));
}


/** Bounded fan-out for filesystem calls: large pin libraries must not launch
 * hundreds of native stat calls in the same tick. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const workers = Math.max(1, Math.min(Math.floor(limit), items.length));
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await task(items[index], index);
    }
  }));
  return results;
}
