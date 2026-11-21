import { prisma } from './db';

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
    where: { playedAt: { gte: since } },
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
