import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import { createBackup, restoreBackup, decryptBackup, backupKey } from './backup';

// These are the only tests that need a live database. They run in CI's
// `migrations` job (which boots Postgres and applies every migration) and are
// skipped anywhere else — so `npm test` with no DB stays green.
const TEST_EMAIL = 'backup-it@jamiomusic.test';
const TEST_ARTIST_SLUG = 'backup-it-artist';
const TEST_TRACK_SLUG = 'backup-it-track';
const TEST_HOOK_URL = 'https://backup-it.test/hook';

async function dbAvailable(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

async function seedFixture(): Promise<void> {
  const user = await prisma.user.upsert({
    where: { email: TEST_EMAIL },
    create: { email: TEST_EMAIL, displayName: 'Backup IT', role: 'superadmin', passwordHash: `${'a'.repeat(16)}:${'b'.repeat(128)}` },
    update: {},
  });
  const artist = await prisma.artist.upsert({
    where: { slug: TEST_ARTIST_SLUG },
    create: { name: 'Backup It Artist', slug: TEST_ARTIST_SLUG },
    update: {},
  });
  await prisma.track.upsert({
    where: { slug: TEST_TRACK_SLUG },
    create: { slug: TEST_TRACK_SLUG, title: 'Backup It Track', artistName: artist.name, artistId: artist.id, streamUrl: 'https://cdn.example.test/backup-it.mp3', duration: 123 },
    update: {},
  });
  await prisma.webhook.deleteMany({ where: { url: TEST_HOOK_URL } });
  await prisma.webhook.create({ data: { url: TEST_HOOK_URL, secret: 'backup-it-secret', events: ['ingest.completed'] } });
  void user;
}

async function clearFixture(): Promise<void> {
  await prisma.track.deleteMany({ where: { slug: TEST_TRACK_SLUG } });
  await prisma.artist.deleteMany({ where: { slug: TEST_ARTIST_SLUG } });
  await prisma.webhook.deleteMany({ where: { url: TEST_HOOK_URL } });
  await prisma.user.deleteMany({ where: { email: TEST_EMAIL } });
}

test('backup → decrypt round-trip preserves every table count', async (t) => {
  if (!(await dbAvailable())) return t.skip('no DATABASE_URL / database reachable');

  // Force the encrypted, restorable path (the safe default we ship).
  const prevKey = process.env.JAMIO_BACKUP_KEY;
  process.env.JAMIO_BACKUP_KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  await seedFixture();
  let backupFile: string | null = null;
  try {
    const res = await createBackup();
    backupFile = res.file;
    assert.equal(res.encrypted, true, 'with a key set the backup must be encrypted');
    assert.equal(res.restorable, true);

    // Decrypt with the same key and re-verify the nested v3 shape end-to-end.
    const raw = await fs.promises.readFile(path.resolve(process.cwd(), 'backups', res.file), 'utf8');
    assert.ok(raw.includes('jamio-backup-encrypted-v1'), 'envelope must mark the encrypted format');
    const parsed = JSON.parse(decryptBackup(raw, backupKey()!));
    assert.equal(parsed.version, 3);
    assert.equal(parsed.encrypted, true);
    // Comparing against a post-backup `prisma.*.count()` races with parallel
    // test files running against the same database, so verify snapshot
    // self-consistency and fixture presence directly.
    assert.equal(parsed.data.users.length, res.counts.users);
    assert.equal(parsed.data.artists.length, res.counts.artists);
    assert.equal(parsed.data.tracks.length, res.counts.tracks);
    assert.equal(parsed.data.profiles.length, res.counts.profiles);
    assert.equal(parsed.data.profileLikes.length, res.counts.profileLikes);
    assert.equal(parsed.data.profilePlays.length, res.counts.profilePlays);
    assert.equal(parsed.data.playlistMembers.length, res.counts.playlistMembers);
    assert.equal(parsed.data.userFollows.length, res.counts.userFollows);
    assert.equal(parsed.data.trackVariants.length, res.counts.trackVariants);
    assert.equal(parsed.data.webhooks.length, res.counts.webhooks);
    assert.equal(parsed.data.auditLogs.length, res.counts.auditLogs);
    assert.equal(parsed.data.ingestJobs.length, res.counts.ingestJobs);
    assert.ok(res.counts.tracks >= 1, 'fixture track must be captured');
    assert.ok(parsed.data.users.some((u: { email: string }) => u.email === TEST_EMAIL), 'fixture user must be captured');
    assert.ok(parsed.data.artists.some((a: { slug: string }) => a.slug === TEST_ARTIST_SLUG), 'fixture artist must be captured');
    assert.ok(parsed.data.tracks.some((tr: { slug: string }) => tr.slug === TEST_TRACK_SLUG), 'fixture track must be captured');
    // Webhook secrets are credentials and must never ride in a snapshot.
    const hook = parsed.data.webhooks.find((w: { url: string }) => w.url === TEST_HOOK_URL);
    assert.ok(hook, 'fixture webhook must be captured');
    assert.equal(hook.secret, undefined, 'webhook secret must be stripped');

    // Restoring the fixture rows is additive and idempotent (skipDuplicates):
    // re-inserting the same rows must not create duplicates or throw.
    const ids = parsed.data.tracks.map((r: { id: string }) => r.id);
    const created = await prisma.track.createMany({ data: parsed.data.tracks, skipDuplicates: true });
    assert.equal(created.count, 0, 'existing rows are skipped, none duplicated');
    assert.ok(ids.length >= 1);
  } finally {
    if (prevKey === undefined) delete process.env.JAMIO_BACKUP_KEY;
    else process.env.JAMIO_BACKUP_KEY = prevKey;
    await clearFixture();
    if (backupFile) await fs.promises.rm(path.resolve(process.cwd(), 'backups', backupFile), { force: true });
  }
});

test('the Session_expiresAt index added in migration 20261109000000 exists', async (t) => {
  if (!(await dbAvailable())) return t.skip('no DATABASE_URL / database reachable');
  const rows = await prisma.$queryRaw<Array<{ indexname: string }>>`
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'Session' AND indexname = 'Session_expiresAt_idx'`;
  assert.equal(rows.length, 1, 'pruneExpiredSessions deletes by expiresAt and needs this index');
});

test('restoreBackup dry-run reports without writing, and refuses unknown files', async (t) => {
  if (!(await dbAvailable())) return t.skip('no DATABASE_URL / database reachable');
  const res = await createBackup();
  const marker = `dry-run-marker-${Date.now()}`;
  let markerId: string | null = null;
  try {
    // A row this test owns: the dry run must leave *it* untouched. Comparing a
    // global `track.count()` would race with the other test files, which run in
    // parallel against the same database and create tracks mid-window.
    const created = await prisma.track.create({
      data: { slug: marker, title: marker, artistName: 'Dry Run', streamUrl: `/api/v1/media/${marker}`, duration: 12 },
      select: { id: true },
    });
    markerId = created.id;

    const report = await restoreBackup(res.file, { dryRun: true });
    assert.equal(report.dryRun, true);
    assert.ok(report.backup.version >= 1, 'the snapshot declares a format version');
    assert.ok(report.tables.length >= 20, 'every snapshotted table is reported');
    assert.ok(report.tables.every((row: { written: number }) => row.written === 0), 'a dry run writes nothing');
    const still = await prisma.track.findUnique({ where: { id: markerId }, select: { title: true, duration: true } });
    assert.deepEqual(still, { title: marker, duration: 12 }, 'the dry run must not modify an existing row');
    await assert.rejects(() => restoreBackup('../etc/passwd', { dryRun: true }), /bad backup name/);
    await assert.rejects(() => restoreBackup('does-not-exist.json', { dryRun: true }), /not found/);
  } finally {
    if (markerId) await prisma.track.deleteMany({ where: { id: markerId } });
    await fs.promises.rm(path.resolve(process.cwd(), 'backups', res.file), { force: true });
  }
});
