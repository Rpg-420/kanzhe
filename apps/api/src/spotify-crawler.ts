/**
 * Keyless Spotify & Global Discography Metadata Crawler.
 *
 * Extracts tracklists, albums, and artist metadata from:
 *   1. Public Spotify URLs (`open.spotify.com/track|album|playlist|artist/...`) via
 *      Spotify's public `/embed/` JSON payload + oEmbed fallback (no API key required).
 *   2. iTunes / Apple Music public catalog API for complete artist discographies
 *      (all albums + track counts + genres + HD artwork) before audio matching.
 */
import { USER_AGENT } from '@jamiomusic/sourcer';

export type SpotifyEntityKind = 'track' | 'album' | 'playlist' | 'artist';

export interface SpotifyTrackMeta {
  id: string;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  duration: number;
  coverUrl?: string;
}

export interface SpotifyAlbumMeta {
  id: string;
  title: string;
  artist: string;
  trackCount?: number;
  year?: string;
  genre?: string;
  coverUrl?: string;
}

export interface SpotifyEntityResult {
  kind: SpotifyEntityKind;
  title: string;
  artist?: string;
  coverUrl?: string;
  albums: SpotifyAlbumMeta[];
  tracks: SpotifyTrackMeta[];
}

const SPOTIFY_URL_RE =
  /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?(track|album|playlist|artist)\/([A-Za-z0-9]{22}|[A-Za-z0-9]+)(?:si=|[/?#]|$)/i;

export function parseSpotifyUrl(rawUrl: string): { kind: SpotifyEntityKind; id: string } | null {
  const m = rawUrl.trim().match(SPOTIFY_URL_RE);
  if (!m) return null;
  let id = m[2]!;
  if (id.length > 22 && id.endsWith('si')) id = id.slice(0, 22);
  return {
    kind: m[1]!.toLowerCase() as SpotifyEntityKind,
    id,
  };
}

/** Extract JSON entity from Spotify public embed HTML. */
export function parseSpotifyEmbedHtml(
  html: string,
  kind: SpotifyEntityKind,
  fallbackId: string,
): SpotifyEntityResult | null {
  const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!nextMatch?.[1]) return null;
  try {
    const json = JSON.parse(nextMatch[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                title?: string;
                subtitle?: string;
                artists?: Array<{ name?: string }>;
                coverArt?: { sources?: Array<{ url?: string }> };
                images?: Array<{ url?: string }>;
                duration?: number;
                trackList?: Array<{
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                }>;
              };
            };
          };
        };
      };
    };

    const entity = json.props?.pageProps?.state?.data?.entity;
    if (!entity) return null;

    const entityTitle = (entity.name ?? entity.title ?? '').trim() || 'Spotify';
    const coverUrl =
      entity.coverArt?.sources?.[0]?.url
      ?? entity.images?.[0]?.url
      ?? undefined;
    const entityArtist =
      entity.artists?.map((a) => a.name).filter(Boolean).join(', ')
      || entity.subtitle?.trim()
      || undefined;

    const tracks: SpotifyTrackMeta[] = [];
    if (Array.isArray(entity.trackList) && entity.trackList.length > 0) {
      for (const t of entity.trackList) {
        const title = (t.title ?? '').trim();
        if (!title) continue;
        const uriParts = (t.uri ?? '').split(':');
        const id = uriParts[uriParts.length - 1] || `${fallbackId}-${tracks.length}`;
        tracks.push({
          id,
          title,
          artist: (t.subtitle ?? entityArtist ?? 'Unknown Artist').trim(),
          album: kind === 'album' ? entityTitle : undefined,
          duration: Math.max(0, Math.round(Number(t.duration ?? 0) / 1000)),
          coverUrl,
        });
      }
    } else if (kind === 'track') {
      tracks.push({
        id: fallbackId,
        title: entityTitle,
        artist: entityArtist ?? 'Unknown Artist',
        duration: Math.max(0, Math.round(Number(entity.duration ?? 0) / 1000)),
        coverUrl,
      });
    }

    return {
      kind,
      title: entityTitle,
      artist: entityArtist,
      coverUrl,
      albums: kind === 'album'
        ? [{
            id: fallbackId,
            title: entityTitle,
            artist: entityArtist ?? 'Unknown Artist',
            trackCount: tracks.length,
            coverUrl,
          }]
        : [],
      tracks,
    };
  } catch {
    return null;
  }
}

export async function fetchSpotifyEntity(rawUrl: string): Promise<SpotifyEntityResult> {
  const parsed = parseSpotifyUrl(rawUrl);
  if (!parsed) {
    throw new Error('لینک اسپاتیفای معتبر نیست (فرمت مجاز: open.spotify.com/track|album|playlist|artist/...)');
  }

  const embedUrl = `https://open.spotify.com/embed/${parsed.kind}/${parsed.id}`;
  const res = await fetch(embedUrl, {
    headers: { 'user-agent': USER_AGENT, accept: 'text/html' },
    signal: AbortSignal.timeout(12_000),
  });
  if (res.ok) {
    const html = await res.text();
    const extracted = parseSpotifyEmbedHtml(html, parsed.kind, parsed.id);
    if (extracted && (extracted.tracks.length > 0 || extracted.albums.length > 0)) {
      if (parsed.kind === 'artist' && extracted.title) {
        const discog = await searchDiscographyMetadata(extracted.title, 80).catch(() => ({ albums: [], tracks: [] }));
        const seenAlbumTitles = new Set(extracted.albums.map((a) => a.title.toLowerCase()));
        for (const a of discog.albums) {
          if (!seenAlbumTitles.has(a.title.toLowerCase())) {
            seenAlbumTitles.add(a.title.toLowerCase());
            extracted.albums.push(a);
          }
        }
        const seenTrackTitles = new Set(extracted.tracks.map((t) => t.title.toLowerCase()));
        for (const t of discog.tracks) {
          if (!seenTrackTitles.has(t.title.toLowerCase())) {
            seenTrackTitles.add(t.title.toLowerCase());
            extracted.tracks.push(t);
          }
        }
      }
      return extracted;
    }
  }

  // Fallback to Spotify public oEmbed
  const oembedRes = await fetch(
    `https://open.spotify.com/oembed?url=${encodeURIComponent(rawUrl.trim())}`,
    { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) },
  );
  if (oembedRes.ok) {
    const o = (await oembedRes.json()) as { title?: string; thumbnail_url?: string };
    const rawTitle = (o.title ?? '').trim() || 'Spotify Track';
    const parts = rawTitle.split(/\s+[-–—]\s+/);
    const title = parts.length > 1 ? parts.slice(1).join(' - ').trim() : rawTitle;
    const artist = parts.length > 1 ? parts[0]!.trim() : 'Spotify Artist';
    return {
      kind: parsed.kind,
      title: rawTitle,
      artist,
      coverUrl: o.thumbnail_url,
      albums: [],
      tracks: [{
        id: parsed.id,
        title,
        artist,
        duration: 0,
        coverUrl: o.thumbnail_url,
      }],
    };
  }

  throw new Error('دریافت اطلاعات از Spotify ناموفق بود');
}

/**
 * Search full discography metadata (albums + tracks + genres) via iTunes public catalog
 * so Spotify/YouTube Music crawlers know every album and track count before importing.
 */
export async function searchDiscographyMetadata(
  query: string,
  limit = 25,
): Promise<{ albums: SpotifyAlbumMeta[]; tracks: SpotifyTrackMeta[] }> {
  const term = query.trim();
  if (!term) return { albums: [], tracks: [] };

  const [albRes, songRes] = await Promise.allSettled([
    fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=album&limit=15`,
      { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) },
    ),
    fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=${Math.min(Math.max(limit, 1), 50)}`,
      { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) },
    ),
  ]);

  const albums: SpotifyAlbumMeta[] = [];
  if (albRes.status === 'fulfilled' && albRes.value.ok) {
    const data = (await albRes.value.json()) as {
      results?: Array<{
        collectionId?: number;
        collectionName?: string;
        artistName?: string;
        trackCount?: number;
        releaseDate?: string;
        primaryGenreName?: string;
        artworkUrl100?: string;
      }>;
    };
    for (const a of data.results ?? []) {
      if (!a.collectionId || !a.collectionName) continue;
      albums.push({
        id: `itunes-alb-${a.collectionId}`,
        title: a.collectionName,
        artist: a.artistName ?? term,
        trackCount: a.trackCount,
        year: a.releaseDate ? a.releaseDate.slice(0, 4) : undefined,
        genre: a.primaryGenreName,
        coverUrl: a.artworkUrl100?.replace('100x100bb', '600x600bb'),
      });
    }
  }

  const tracks: SpotifyTrackMeta[] = [];
  if (songRes.status === 'fulfilled' && songRes.value.ok) {
    const data = (await songRes.value.json()) as {
      results?: Array<{
        trackId?: number;
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        primaryGenreName?: string;
        trackTimeMillis?: number;
        artworkUrl100?: string;
      }>;
    };
    for (const s of data.results ?? []) {
      if (!s.trackId || !s.trackName) continue;
      tracks.push({
        id: `itunes-trk-${s.trackId}`,
        title: s.trackName,
        artist: s.artistName ?? term,
        album: s.collectionName,
        genre: s.primaryGenreName,
        duration: Math.max(0, Math.round(Number(s.trackTimeMillis ?? 0) / 1000)),
        coverUrl: s.artworkUrl100?.replace('100x100bb', '600x600bb'),
      });
    }
  }

  return { albums, tracks };
}

/** Fetch complete tracklist for an iTunes / Apple Music album (`itunes-alb-<id>` or numeric id). */
export async function fetchItunesAlbumTracks(
  rawId: string,
): Promise<{ albumTitle: string; artist: string; coverUrl?: string; year?: string; genre?: string; tracks: SpotifyTrackMeta[] }> {
  const id = rawId.replace(/^itunes-alb-/i, '').trim();
  const res = await fetch(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&entity=song&limit=100`,
    { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(12_000) },
  );
  if (!res.ok) throw new Error(`iTunes album lookup failed (${res.status})`);
  const data = (await res.json()) as {
    results?: Array<{
      wrapperType?: string;
      collectionName?: string;
      artistName?: string;
      releaseDate?: string;
      primaryGenreName?: string;
      artworkUrl100?: string;
      trackId?: number;
      trackName?: string;
      trackTimeMillis?: number;
    }>;
  };
  const rows = data.results ?? [];
  const col = rows.find((r) => r.wrapperType === 'collection');
  const albumTitle = col?.collectionName ?? 'Album';
  const artist = col?.artistName ?? 'Unknown Artist';
  const coverUrl = col?.artworkUrl100?.replace('100x100bb', '600x600bb');
  const year = col?.releaseDate ? col.releaseDate.slice(0, 4) : undefined;
  const genre = col?.primaryGenreName;

  const tracks: SpotifyTrackMeta[] = [];
  for (const r of rows) {
    if (r.wrapperType !== 'track' || !r.trackName) continue;
    tracks.push({
      id: `itunes-trk-${r.trackId ?? tracks.length}`,
      title: r.trackName,
      artist: r.artistName ?? artist,
      album: albumTitle,
      genre: r.primaryGenreName ?? genre,
      duration: Math.max(0, Math.round(Number(r.trackTimeMillis ?? 0) / 1000)),
      coverUrl: r.artworkUrl100?.replace('100x100bb', '600x600bb') ?? coverUrl,
    });
  }
  return { albumTitle, artist, coverUrl, year, genre, tracks };
}
