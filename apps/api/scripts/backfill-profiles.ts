/**
 * Seed one default profile per account and copy the account-level taste into it.
 *
 * Family profiles keep likes and play history per profile. For an account that
 * predates the feature, this copies the existing account-level `Like` rows into
 * the default profile's `ProfileLike` rows, and the most recent `PlayEvent` rows
 * into `ProfilePlay`. It is idempotent — re-running only fills what is missing —
 * and it never deletes the account-level rows.

 *   npx tsx scripts/backfill-profiles.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/** How many of an account's most recent plays each default profile inherits. */
const PLAY_BACKFILL_LIMIT = 500;

async function main() {
  const users = await prisma.user.findMany({ select: { id: true } });
  let profilesMade = 0;
  let likesCopied = 0;
  let playsCopied = 0;

  for (const u of users) {
    let profile = await prisma.profile.findFirst({ where: { userId: u.id, isDefault: true } });
    if (!profile) {
      profile = await prisma.profile.create({
        data: { userId: u.id, name: 'من', isDefault: true },
      });
      profilesMade += 1;
    }

    const likes = await prisma.like.findMany({ where: { userId: u.id }, select: { trackId: true, createdAt: true } });
    for (const l of likes) {
      const res = await prisma.profileLike.upsert({
        where: { profileId_trackId: { profileId: profile.id, trackId: l.trackId } },
        update: {},
        create: { profileId: profile.id, trackId: l.trackId, createdAt: l.createdAt },
      });
      if (res) likesCopied += 1;
    }

    const events = await prisma.playEvent.findMany({
      where: { userId: u.id },
      orderBy: { playedAt: 'desc' },
      take: PLAY_BACKFILL_LIMIT,
      select: { trackId: true, playedAt: true },
    });
    const existing = new Set(
      (await prisma.profilePlay.findMany({ where: { profileId: profile.id }, select: { trackId: true } })).map((p) => p.trackId),
    );
    for (const e of events) {
      if (existing.has(e.trackId)) continue;
      await prisma.profilePlay.create({ data: { profileId: profile.id, trackId: e.trackId, playedAt: e.playedAt } });
      playsCopied += 1;
    }
  }

  console.log(`backfill done — users=${users.length} profilesCreated=${profilesMade} likesCopied=${likesCopied} playsCopied=${playsCopied}`);
}

main().finally(() => prisma.$disconnect());
