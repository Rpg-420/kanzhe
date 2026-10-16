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
 * answered 2xx/206 AND the bytes are actually audio. A 200 that returns an HTML
 * error/login page is not a stream — reject it (docs/ARCHITECTURE.md).
 */
export async function probeStream(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-255', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status !== 200 && res.status !== 206) return false;
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    if (type.includes('text/html') || type.includes('application/json')) return false; // error page / JSON API, not audio
    return true;
  } catch {
    return false;
  }
}
