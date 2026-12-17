import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

/**
 * Auto-curated playlists (docs/ADMIN.md §3). Aggregates **real** PlayEvents into
 * a normal, admin-overridable `Playlist` row: one auto playlist per `kind`
 * (upserted, never duplicated), regenerated on demand or on a schedule via the
 * `playlist.generate` job. It never invents plays — an empty window means no
 * playlist, not a fabricated chart.
 */
export type AutoKind = 'weekly_top' | 'monthly_top';
export const AUTO_KINDS: AutoKind[] = ['weekly_top', 'monthly_top'];

const WINDOW_DAYS: Record<AutoKind, number> = { weekly_top: 7, monthly_top: 30 };
const TITLES: Record<AutoKind, string> = { weekly_top: 'هفتگی — برترین‌ها', monthly_top: 'ماهانه — برترین‌ها' };
const DESCRIPTION = 'ساخته‌شده خودکار از پخش‌های واقعی — قابل ویرایش در پنل ادمین';
const LIMIT = 20;

export async function generateAutoPlaylist(kind: AutoKind): Promise<{ kind: AutoKind; title: string; trackCount: number } | null> {
  const owner =
    (await prisma.user.findFirst({ where: { role: 'superadmin' }, orderBy: { createdAt: 'asc' } })) ??
    (await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } }));
  if (!owner) return null;

  const since = new Date(Date.now() - WINDOW_DAYS[kind] * 86_400_000);
  const grouped = await prisma.playEvent.groupBy({
    by: ['trackId'],
    where: { playedAt: { gte: since }, track: { hiddenFromPublic: false } },
    _count: { trackId: true },
    orderBy: { _count: { trackId: 'desc' } },
    take: LIMIT,
  });
  if (grouped.length === 0) return null;

  const trackIds = grouped.map((g) => g.trackId);
  const title = TITLES[kind];
  const cover = (await prisma.track.findUnique({ where: { id: trackIds[0] }, select: { coverUrl: true } }))?.coverUrl ?? null;
  // Read-or-create and the item swap share one transaction-scoped lock per kind;
  // concurrent scheduled/admin regenerations cannot create duplicate auto lists.
  const lockId = [...`auto:${kind}`].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 0);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;
    const existing = await tx.playlist.findFirst({ where: { isAuto: true, autoKind: kind }, select: { id: true } });
    const playlist = existing
      ? await tx.playlist.update({ where: { id: existing.id }, data: { title, coverUrl: cover, isPublic: true, description: DESCRIPTION } })
      : await tx.playlist.create({
          data: { ownerId: owner.id, title, description: DESCRIPTION, isPublic: true, coverUrl: cover, isAuto: true, autoKind: kind },
        });
    // Swap items atomically: a crash between delete and insert cannot leave an
    // auto playlist empty until the next scheduled run.
    await tx.playlistItem.deleteMany({ where: { playlistId: playlist.id } });
    await tx.playlistItem.createMany({
      data: trackIds.map((trackId, i) => ({ playlistId: playlist.id, trackId, position: i })),
      skipDuplicates: true,
    });
  });
  return { kind, title, trackCount: trackIds.length };
}

export async function generateAutoPlaylists(): Promise<Array<{ kind: AutoKind; title: string; trackCount: number }>> {
  const out: Array<{ kind: AutoKind; title: string; trackCount: number }> = [];
  for (const kind of AUTO_KINDS) {
    const r = await generateAutoPlaylist(kind);
    if (r) out.push(r);
  }
  return out;
}

const SMART_MOODS: Array<{ kind: string; title: string; keywords: string[] }> = [
  { kind: 'persian_pop_hits', title: 'پاپ ایرانی برتر (هوشمند)', keywords: ['پاپ', 'persian pop', 'محسن یگانه', 'چاوشی', 'شادمهر', 'بهنام بانی', 'بابک جهانبخش', 'عسگری', 'فرزاد فرخ', 'آصف آریا', 'moein', 'yeganeh', 'chavoshi', 'shadmehr'] },
  { kind: 'persian_rap', title: 'رپ و هیپ‌هاپ فارسی (هوشمند)', keywords: ['رپ', 'هیپ', 'خلسه', 'تتلو', 'یاس', 'پیشرو', 'حصین', 'شایع', 'اپیکور', 'بهرام', 'khalse', 'yas', 'pishro', 'tataloo', 'shaye', 'rap', 'hip'] },
  { kind: 'persian_nostalgia', title: 'نوستالژی و خاطره‌انگیز ایرانی (هوشمند)', keywords: ['هایده', 'معین', 'ابی', 'داریوش', 'گوگوش', 'مهستی', 'ستار', 'سنتی', 'شجریان', 'haydeh', 'moein', 'ebi', 'dariush', 'googoosh', 'nostalg'] },
  { kind: 'persian_party', title: 'دورهمی و شاد ایرانی (هوشمند)', keywords: ['شاد', 'ریمیکس', 'بندری', '۶و۸', 'انرژی', 'باشگاه', 'remix', 'dance', 'party', 'club', 'dj'] },
  { kind: 'persian_night', title: 'شبانه و دلتنگی فارسی (هوشمند)', keywords: ['شب', 'باران', 'پاییز', 'غمگین', 'دلتنگ', 'آرام', 'گیتار', 'پیانو', 'chill', 'calm', 'night', 'acoustic'] },
  { kind: 'mood_drive', title: 'جاده و رانندگی (هوشمند)', keywords: ['pop', 'rock', 'drive', 'road', 'پاپ', 'جاده', 'سفر'] },
];

async function upsertAutoPlaylist(ownerId: string, kind: string, title: string, trackIds: string[]) {
  if (trackIds.length === 0) return null;
  const cover = (await prisma.track.findUnique({ where: { id: trackIds[0] }, select: { coverUrl: true } }))?.coverUrl ?? null;
  const lockId = [...`auto:${kind}`].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 0);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;
    const existing = await tx.playlist.findFirst({ where: { isAuto: true, autoKind: kind }, select: { id: true } });
    const playlist = existing
      ? await tx.playlist.update({ where: { id: existing.id }, data: { title, coverUrl: cover, isPublic: true, description: DESCRIPTION } })
      : await tx.playlist.create({
          data: { ownerId, title, description: DESCRIPTION, isPublic: true, coverUrl: cover, isAuto: true, autoKind: kind },
        });
    await tx.playlistItem.deleteMany({ where: { playlistId: playlist.id } });
    await tx.playlistItem.createMany({
      data: trackIds.map((trackId, i) => ({ playlistId: playlist.id, trackId, position: i })),
      skipDuplicates: true,
    });
  });
  return { kind, title, trackCount: trackIds.length };
}

/**
 * Generates & refreshes smart auto-playlists by Mood and Top Genres from the
 * live track catalog (no play-history required).
 */
export async function generateSmartCatalogPlaylists() {
  const owner =
    (await prisma.user.findFirst({ where: { role: 'superadmin' }, orderBy: { createdAt: 'asc' } })) ??
    (await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } }));
  if (!owner) return [];

  const results: Array<{ kind: string; title: string; trackCount: number }> = [];

  // Mood rails: match keywords in the database so the whole catalogue is
  // searchable, instead of only the 500 newest imports.
  for (const mood of SMART_MOODS) {
    const matched = (await prisma.track.findMany({
      where: {
        hiddenFromPublic: false,
        OR: mood.keywords.flatMap((kw) => [
          { title: { contains: kw, mode: 'insensitive' as const } },
          { artistName: { contains: kw, mode: 'insensitive' as const } },
          { genre: { contains: kw, mode: 'insensitive' as const } },
          { searchText: { contains: kw } },
        ]),
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true },
    })).map((t) => t.id);
    if (matched.length >= 2) {
      const saved = await upsertAutoPlaylist(owner.id, mood.kind, mood.title, matched);
      if (saved) results.push(saved);
    }
  }

  // Top genres counted in Postgres, then hydrated per genre (40 tracks each)
  // rather than sampled from one 500-row page.
  const genreCounts = await prisma.track.groupBy({
    by: ['genre'],
    where: { hiddenFromPublic: false, genre: { not: null } },
    _count: { id: true },
    orderBy: { _count: { id: 'desc' } },
    take: 8,
  });
  const topGenres: string[] = [];
  for (const row of genreCounts) {
    const name = row.genre?.trim();
    if (name) topGenres.push(name);
  }
  for (const genre of topGenres) {
    const ids = (await prisma.track.findMany({
      where: { hiddenFromPublic: false, genre },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { id: true },
    })).map((t) => t.id);
    if (ids.length >= 2) {
      const kind = `genre_${genre.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, '_')}`;
      const saved = await upsertAutoPlaylist(owner.id, kind, `برترین‌های سبک ${genre}`, ids);
      if (saved) results.push(saved);
    }
  }

  const recentTracks = await prisma.track.findMany({
    where: { hiddenFromPublic: false },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { id: true },
  });

  // Time-of-day dynamic mix (Morning / Afternoon / Night)
  const hour = new Date().getHours();
  const dailyTitle =
    hour < 12 ? 'میکس صبحگاهی (هوشمند)' : hour < 18 ? 'میکس عصرگاهی (هوشمند)' : 'میکس شبانه (هوشمند)';
  const dailyIds = recentTracks.slice(0, 15).map((t) => t.id);
  const dailySaved = await upsertAutoPlaylist(owner.id, 'daily_mix', dailyTitle, dailyIds);
  if (dailySaved) results.push(dailySaved);

  // Fallback general mix if catalog has tracks
  const recentIds = recentTracks.map((t) => t.id);
  const recentSaved = await upsertAutoPlaylist(owner.id, 'fresh_drops', 'تازه‌های برگزیده آرشیو', recentIds);
  if (recentSaved) results.push(recentSaved);

  return results;
}

export async function registerAutoPlaylistRoutes(app: FastifyInstance) {
  app.post('/api/v1/admin/playlists/auto-smart', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const playlists = await generateSmartCatalogPlaylists();
    return { ok: true, generated: playlists.length, playlists };
  });
}
