import { prisma } from './db';
import { resolveOrCreateArtist } from './lib/artist-match';
import { buildTrackSearchText } from './lib/search-core';
import { slugify } from './lib';
import { resolverStreamUrl } from './discover';

/**
 * Chart ingestion — the growth path that does not depend on a Persian music site.
 *
 * Deezer's public chart API needs no key and returns the current global top
 * list with full metadata. Its audio is only a 30-second preview, so the audio is
 * NOT taken from it: the metadata enters the catalogue and the stream URL points
 * at our resolver, which returns the complete track (SoundCloud/YouTube/…). The
 * rows are stored unmeasured, so the stream-health patrol verifies them.
 *
 * The same tracks become a public playlist, which is what a "popular playlists"
 * tab is for.
 */

export interface ChartSyncResult {
  source: string;
  seen: number;
  saved: number;
  playlist: { id: string; title: string; trackCount: number } | null;
}

interface DeezerChartTrack {
  id?: number;
  title?: string;
  duration?: number;
  artist?: { name?: string };
  album?: { title?: string; cover_medium?: string; cover_big?: string };
}

const DEEZER_CHART = 'https://api.deezer.com/chart/0/tracks?limit=';
const USER_AGENT = 'JamioMusic/0.1 (+https://github.com/jamiomusic)';

/** Find-or-create the system playlist that mirrors a chart, then replace its items. */
async function upsertChartPlaylist(
  autoKind: string,
  title: string,
  description: string,
  trackIds: string[],
): Promise<{ id: string; title: string; trackCount: number } | null> {
  if (trackIds.length === 0) return null;
  const owner =
    (await prisma.user.findFirst({ where: { role: 'superadmin' }, orderBy: { createdAt: 'asc' }, select: { id: true } })) ??
    (await prisma.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }));
  if (!owner) return null;

  const cover = await prisma.track.findUnique({ where: { id: trackIds[0] }, select: { coverUrl: true } });
  const existing = await prisma.playlist.findFirst({ where: { isAuto: true, autoKind }, select: { id: true } });
  const playlist = existing
    ? await prisma.playlist.update({
        where: { id: existing.id },
        data: { title, description, isPublic: true, coverUrl: cover?.coverUrl ?? null },
        select: { id: true },
      })
    : await prisma.playlist.create({
        data: {
          ownerId: owner.id,
          title,
          description,
          isPublic: true,
          isAuto: true,
          autoKind,
          coverUrl: cover?.coverUrl ?? null,
        },
        select: { id: true },
      });

  // Replace the item set: a chart rotates, and stale entries would drift.
  await prisma.playlistItem.deleteMany({ where: { playlistId: playlist.id } });
  await prisma.playlistItem.createMany({
    data: trackIds.map((trackId, position) => ({ playlistId: playlist.id, trackId, position })),
  });
  return { id: playlist.id, title, trackCount: trackIds.length };
}

export async function syncDeezerChart(limit = 50): Promise<ChartSyncResult> {
  const take = Math.min(Math.max(1, Math.floor(limit)), 100);
  const res = await fetch(`${DEEZER_CHART}${take}`, {
    headers: { 'User-Agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Deezer chart answered ${res.status}`);
  const payload = (await res.json().catch(() => null)) as { data?: DeezerChartTrack[] } | null;
  const items = Array.isArray(payload?.data) ? payload!.data! : [];

  let saved = 0;
  const trackIds: string[] = [];
  for (const item of items) {
    const title = (item.title ?? '').trim();
    const artistName = (item.artist?.name ?? '').trim();
    if (!title || !artistName) continue;

    const artist = await resolveOrCreateArtist(artistName).catch(() => null);
    if (!artist) continue;

    const existing = await prisma.track.findUnique({
      where: { title_artistName: { title, artistName: artist.name } },
      select: { id: true },
    });
    if (existing) {
      trackIds.push(existing.id);
      continue;
    }

    const created = await prisma.track
      .create({
        data: {
          slug: `${slugify(`${artist.name}-${title}`, 'dz')}-${Date.now().toString(36)}`,
          title,
          artistName: artist.name,
          artistId: artist.id,
          albumTitle: (item.album?.title ?? '').trim() || null,
          coverUrl: item.album?.cover_big ?? item.album?.cover_medium ?? '',
          streamUrl: resolverStreamUrl(artist.name, title),
          duration: Math.max(0, Math.round(Number(item.duration) || 0)),
          qualityBitrate: 192,
          source: 'DEEZER',
          sourceId: typeof item.id === 'number' ? `deezer-chart-${item.id}` : null,
          hasMeasuredStream: false,
          searchText: buildTrackSearchText(title, artist.name),
        },
        select: { id: true },
      })
      .catch(() => null);
    if (!created) continue;
    trackIds.push(created.id);
    saved += 1;
  }

  const playlist = await upsertChartPlaylist(
    'chart_deezer',
    'برترین‌های جهانی این هفته',
    'چارت جهانی Deezer؛ متادیتا از منبع، صدا از زنجیرهٔ خودمان — بدون نسخهٔ دمو',
    trackIds,
  ).catch(() => null);

  return { source: 'DEEZER', seen: items.length, saved, playlist };
}
