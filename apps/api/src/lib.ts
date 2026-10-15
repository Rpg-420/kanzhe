/** Shared helpers: slugs + the archive-first stream probe (Phase-1 port). */
export function slugify(input: string, prefix = ''): string {
  const base = input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'x';
  return prefix ? `${prefix}-${base}` : base;
}

/**
 * Archive-first gate: a stream URL is only trustworthy if a live Range request
 * answered 2xx/206. Everything else is rejected — no invented URLs, ever.
 */
export async function probeStream(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-255', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(15000),
    });
    return res.status === 206 || res.status === 200;
  } catch {
    return false;
  }
}
