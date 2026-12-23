/**
 * Pure matching helpers for recovering real cover artwork. A recovery script
 * must never attach a random chart image to a track merely because an upstream
 * search returned a result: provider results are accepted only when normalized
 * title and artist evidence agree.
 */
export interface RecoveryRow {
  source: string;
  sourceId: string | null;
  sourceUrl: string | null;
  streamUrl: string;
  title: string;
  artistName: string;
}

export function normalizeMatchText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064A\u0649]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[\s\-–—([]*(?:128|192|256|320)\s*(?:kbps)?[)\]]?\s*$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function tokens(value: string): string[] {
  return normalizeMatchText(value).split(' ').filter((token) => token.length > 1);
}

export function titleMatches(query: string, candidate: string): boolean {
  const a = normalizeMatchText(query);
  const b = normalizeMatchText(candidate);
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))
      && Math.min(a.length, b.length) / Math.max(a.length, b.length) >= 0.45) return true;
  const at = tokens(query);
  const bt = tokens(candidate);
  if (at.length === 0 || bt.length === 0) return false;
  const set = new Set(bt);
  const overlap = at.filter((token) => set.has(token)).length;
  return overlap >= 1 && overlap / at.length >= 0.72;
}

export function artistMatches(query: string, candidate: string): boolean {
  const a = normalizeMatchText(query);
  const b = normalizeMatchText(candidate);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const at = tokens(query);
  const bt = new Set(tokens(candidate));
  if (at.length === 0 || bt.size === 0) return false;
  const overlap = at.filter((token) => bt.has(token)).length;
  return overlap >= 1 && overlap / Math.min(at.length, bt.size) >= 0.5;
}

export function artworkMatches(queryArtist: string, queryTitle: string, artist: string, title: string): boolean {
  return titleMatches(queryTitle, title) && artistMatches(queryArtist, artist);
}

/** Stricter identity for artist portraits (prevents a group row taking a solo photo). */
export function sameArtistName(query: string, candidate: string): boolean {
  const a = normalizeMatchText(query);
  const b = normalizeMatchText(candidate);
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))
      && Math.min(a.length, b.length) / Math.max(a.length, b.length) >= 0.6) return true;
  const at = new Set(tokens(query));
  const bt = new Set(tokens(candidate));
  if (at.size === 0 || bt.size === 0) return false;
  const overlap = [...at].filter((token) => bt.has(token)).length;
  return overlap / Math.max(at.size, bt.size) >= 0.8;
}

export function extractAudiusId(row: Pick<RecoveryRow, 'sourceId' | 'streamUrl'>): string | null {
  const fromStream = /\/tracks\/([A-Za-z0-9]{5,16})(?:[/?]|$)/.exec(row.streamUrl)?.[1];
  if (fromStream) return fromStream;
  const sid = row.sourceId?.trim();
  if (!sid) return null;
  if (/^[A-Za-z0-9]{5,16}$/.test(sid)) return sid;
  const parts = sid.split('-').filter((part) => part && part.toLowerCase() !== 'audius');
  const candidate = parts.find((part) => /^[A-Za-z0-9]{5,16}$/.test(part));
  return candidate ?? null;
}

export function extractYoutubeId(row: Pick<RecoveryRow, 'sourceId' | 'streamUrl'>): string | null {
  const fromStream = /\/(?:yt-stream|yt-search-stream)\/([A-Za-z0-9_-]{11})(?:[/?]|$)/.exec(row.streamUrl)?.[1];
  if (fromStream) return fromStream;
  return /(?:youtube|youtub-yt)-([A-Za-z0-9_-]{11})(?:-|$)/.exec(row.sourceId ?? '')?.[1] ?? null;
}

export function extractItunesId(row: Pick<RecoveryRow, 'sourceId' | 'sourceUrl'>): string | null {
  const sid = row.sourceId ?? '';
  const fromSource = /(?:^|-)itunes-(?:trk|track|chart)-?(\d{3,})/.exec(sid)?.[1];
  if (fromSource) return fromSource;
  return /itunes\.com\/[^/]+\/[^/]+\/id(\d{3,})/i.exec(row.sourceUrl ?? '')?.[1] ?? null;
}

export function extractDeezerId(row: Pick<RecoveryRow, 'sourceId' | 'sourceUrl'>): string | null {
  const fromSource = /(?:^|-)deezer-(?:chart|track|trk)-?(\d{3,})/.exec(row.sourceId ?? '')?.[1];
  if (fromSource) return fromSource;
  return /deezer\.com\/(?:[a-z]{2}\/)?track\/(\d+)/i.exec(row.sourceUrl ?? '')?.[1] ?? null;
}

export function extractSpotifyId(row: Pick<RecoveryRow, 'sourceId'>): { kind: 'track'; id: string } | null {
  // Both legacy prefixes carry a 22-char Spotify track id; the spotify web
  // oEmbed endpoint confirms the entity kind by answering 200 for /track/<id>.
  const match = /^(?:spalb|spotif)-sp-([A-Za-z0-9]{22})(?:-|$)/.exec(row.sourceId ?? '');
  return match?.[1] ? { kind: 'track', id: match[1] } : null;
}

export function extractOgImage(html: string): string | null {
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = tag[0];
    if (!/(?:property|name)\s*=\s*["'](?:og:)?image["']/i.test(attrs)) continue;
    const content = /content\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (content && /^https?:\/\//i.test(content)) return content.replace(/&amp;/g, '&');
  }
  return null;
}
