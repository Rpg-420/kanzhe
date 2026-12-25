/**
 * Automatic Synced Lyrics (LRC) fetcher via LRCLIB (keyless public API).
 */

export interface LrclibResult {
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export function parseLrclibPayload(data: unknown): LrclibResult | null {
  if (!data || typeof data !== 'object') return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const rec = row as { syncedLyrics?: unknown; plainLyrics?: unknown };
  const syncedLyrics = typeof rec.syncedLyrics === 'string' && rec.syncedLyrics.trim() ? rec.syncedLyrics.trim() : null;
  const plainLyrics = typeof rec.plainLyrics === 'string' && rec.plainLyrics.trim() ? rec.plainLyrics.trim() : null;
  if (!syncedLyrics && !plainLyrics) return null;
  return { syncedLyrics, plainLyrics };
}

export async function fetchSyncedLyricsFromLrclib(
  artistName: string,
  title: string,
): Promise<LrclibResult | null> {
  const artist = artistName.trim();
  const track = title.trim();
  if (!artist || !track) return null;

  const exactUrl =
    `https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist)}` +
    `&track_name=${encodeURIComponent(track)}`;
  try {
    const res = await fetch(exactUrl, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'KanzheRadio/0.6 (+self-hosted)' },
    });
    if (res.ok) {
      const parsed = parseLrclibPayload(await res.json());
      if (parsed) return parsed;
    }
  } catch { /* fallback to search */ }

  const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${artist} ${track}`)}`;
  try {
    const res = await fetch(searchUrl, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'KanzheRadio/0.6 (+self-hosted)' },
    });
    if (res.ok) {
      return parseLrclibPayload(await res.json());
    }
  } catch { /* ignore */ }

  return null;
}
