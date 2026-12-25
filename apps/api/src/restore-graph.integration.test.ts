import assert from 'node:assert/strict';
import { test } from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prisma } from './db';
import { restoreBackup, backupKey } from './backup';
import { hashPassword, verifyPassword } from './auth';
import { openSecretSafe } from './lib/secrets';

test('real restore commits parent-child/profile/factor graph and rolls back a broken graph', async (t) => {
  if (!process.env.DATABASE_URL) return t.skip('requires isolated DATABASE_URL');
  // This test only deletes fixture-owned rows, never replaces/truncates database tables.
  const tag = `restore-graph-${crypto.randomUUID()}`;
  const userId = `${tag}-u`, artistId = `${tag}-a`, trackId = `${tag}-t`, profileId = `${tag}-p`, playlistId = `${tag}-l`;
  const filename = `${tag}.json`;
  const dir = path.resolve('backups');
  const oldKey = process.env.KANZHE_BACKUP_KEY;
  process.env.KANZHE_BACKUP_KEY = 'isolated-fixture-backup-encryption-key';
  const passwordHash = await hashPassword('fixture-password-only');
  const factor = 'JBSWY3DPEHPK3PXP';
  const data = {
    users: [{ id: userId, email: `${tag}@example.test`, displayName: tag, passwordHash, totpEnabled: true, totpSecret: factor }],
    artists: [{ id: artistId, name: tag, slug: tag }],
    tracks: [{ id: trackId, slug: tag, title: tag, artistName: tag, artistId, streamUrl: 'https://example.test/fixture.mp3', syncedLyrics: '[00:01.00]fixture' }],
    trackArtists: [{ trackId, artistId, role: 'primary', position: 0 }],
    profiles: [{ id: profileId, userId, name: 'Fixture' }],
    profileLikes: [{ profileId, trackId }],
    playlists: [{ id: playlistId, ownerId: userId, title: tag }],
    playlistItems: [{ id: `${tag}-i`, playlistId, trackId, position: 0 }],
  };
  async function writeSnapshot(tables: unknown) {
    const plain = JSON.stringify({ version: 3, encrypted: true, restorable: true, createdAt: new Date().toISOString(), data: tables });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', backupKey()!, iv);
    const bytes = Buffer.concat([cipher.update(plain), cipher.final()]);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, filename), JSON.stringify({ format: 'kanzhe-backup-encrypted-v1', iv: iv.toString('base64'), data: bytes.toString('base64'), tag: cipher.getAuthTag().toString('base64') }), { mode: 0o600 });
  }
  try {
    await writeSnapshot(data);
    const report = await restoreBackup(filename, { dryRun: false });
    assert.equal(report.usersNeedingReset.length, 0);
    assert.equal(await prisma.trackArtist.count({ where: { trackId, artistId } }), 1);
    assert.equal(await prisma.profileLike.count({ where: { profileId, trackId } }), 1);
    assert.equal(await prisma.playlistItem.count({ where: { playlistId, trackId } }), 1);
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(await verifyPassword('fixture-password-only', restored.passwordHash), true);
    assert.equal(openSecretSafe(restored.totpSecret), factor);
    assert.equal(restored.totpEnabled, true);
    const failedId = `${tag}-rollback`;
    await writeSnapshot({ artists: [{ id: failedId, name: failedId, slug: failedId }], trackArtists: [{ trackId: `${tag}-missing`, artistId: failedId }] });
    await assert.rejects(() => restoreBackup(filename, { dryRun: false }));
    assert.equal(await prisma.artist.count({ where: { id: failedId } }), 0);
  } finally {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.track.deleteMany({ where: { id: trackId } });
    await prisma.artist.deleteMany({ where: { id: { in: [artistId, `${tag}-rollback`] } } });
    await fs.rm(path.join(dir, filename), { force: true });
    if (oldKey === undefined) delete process.env.KANZHE_BACKUP_KEY; else process.env.KANZHE_BACKUP_KEY = oldKey;
    await prisma.$disconnect();
  }
});
