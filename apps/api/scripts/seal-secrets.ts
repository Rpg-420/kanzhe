import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { isSealed, sealSecret, secretsAtRestEnabled } from '../src/lib/secrets';

/**
 * Seal the credentials already in the database.
 *
 * `sealSecret()` only encrypts what is written *after* `KANZHE_SECRET_KEY` is
 * set: TOTP secrets, webhook signing secrets, the OAuth client secrets / bot
 * token in `Config`, and Last.fm session keys. Everything written before that is
 * still plaintext, so this one-shot pass re-writes those rows as `enc:v1:`
 * envelopes. It is idempotent — a sealed row is left alone — and it never prints
 * a value, only counts and key names.
 *
 *   npx tsx scripts/seal-secrets.ts            # dry run, writes nothing
 *   npx tsx scripts/seal-secrets.ts --apply    # seal in place
 *
 * Losing `KANZHE_SECRET_KEY` afterwards invalidates every sealed row: users must
 * re-enrol TOTP, webhook secrets must be rotated, and the operator pastes the
 * provider credentials again. Back up the key with the backups it protects.
 */
const apply = process.argv.includes('--apply');
const db = new PrismaClient();

/** Config rows that hold credentials — keep in sync with SECRET_CONFIG_KEYS. */
const SECRET_CONFIG_KEYS = ['auth.googleClientSecret', 'auth.telegramBotToken', 'auth.githubClientSecret'];

type Report = { label: string; scanned: number; plaintext: number; sealed: number };

async function main(): Promise<void> {
  if (!secretsAtRestEnabled()) {
    console.error('KANZHE_SECRET_KEY is not set — nothing to seal with. Set it first (openssl rand -base64 32).');
    process.exitCode = 1;
    return;
  }

  const reports: Report[] = [];

  // ── Config: the operator's provider credentials ──────────────────────────
  const configRows = await db.config.findMany({
    where: { key: { in: SECRET_CONFIG_KEYS } },
    select: { key: true, value: true },
  });
  let _configSealed = 0;
  for (const row of configRows) {
    if (!row.value.trim() || isSealed(row.value)) continue;
    if (apply) await db.config.update({ where: { key: row.key }, data: { value: sealSecret(row.value) } });
    _configSealed += 1;
  }
  reports.push({
    label: 'Config (auth.* secrets)',
    scanned: configRows.length,
    plaintext: configRows.filter((r) => r.value.trim() && !isSealed(r.value)).length,
    sealed: configRows.filter((r) => isSealed(r.value)).length,
  });

  // ── User.totpSecret: the 2FA shared secrets ──────────────────────────────
  const totpRows = await db.user.findMany({ where: { totpSecret: { not: null } }, select: { id: true, totpSecret: true } });
  let _totpSealed = 0;
  for (const row of totpRows) {
    if (!row.totpSecret || isSealed(row.totpSecret)) continue;
    if (apply) await db.user.update({ where: { id: row.id }, data: { totpSecret: sealSecret(row.totpSecret) } });
    _totpSealed += 1;
  }
  reports.push({
    label: 'User.totpSecret',
    scanned: totpRows.length,
    plaintext: totpRows.filter((r) => r.totpSecret && !isSealed(r.totpSecret)).length,
    sealed: totpRows.filter((r) => isSealed(r.totpSecret)).length,
  });

  // ── Webhook.secret: outbound signing keys ────────────────────────────────
  const hookRows = await db.webhook.findMany({ where: { secret: { not: null } }, select: { id: true, secret: true } });
  let _hookSealed = 0;
  for (const row of hookRows) {
    if (!row.secret || isSealed(row.secret)) continue;
    if (apply) await db.webhook.update({ where: { id: row.id }, data: { secret: sealSecret(row.secret) } });
    _hookSealed += 1;
  }
  reports.push({
    label: 'Webhook.secret',
    scanned: hookRows.length,
    plaintext: hookRows.filter((r) => r.secret && !isSealed(r.secret)).length,
    sealed: hookRows.filter((r) => isSealed(r.secret)).length,
  });

  // ── LastfmLink.sessionKey: the user's Last.fm bearer key ─────────────────
  const lastfmRows = await db.lastfmLink.findMany({ select: { userId: true, sessionKey: true } });
  let _lastfmSealed = 0;
  for (const row of lastfmRows) {
    if (isSealed(row.sessionKey)) continue;
    if (apply) await db.lastfmLink.update({ where: { userId: row.userId }, data: { sessionKey: sealSecret(row.sessionKey) } });
    _lastfmSealed += 1;
  }
  reports.push({
    label: 'LastfmLink.sessionKey',
    scanned: lastfmRows.length,
    plaintext: lastfmRows.filter((r) => !isSealed(r.sessionKey)).length,
    sealed: lastfmRows.filter((r) => isSealed(r.sessionKey)).length,
  });

  console.log(apply ? 'Sealed in place:' : 'Dry run (pass --apply to write):');
  for (const r of reports) {
    console.log(`  ${r.label}: ${r.scanned} row(s), ${r.sealed} already sealed, ${r.plaintext} plaintext${apply ? ` (${r.plaintext} sealed now)` : ''}`);
  }
  const pending = reports.reduce((sum, r) => sum + r.plaintext, 0);
  if (!apply && pending) console.log(`\n${pending} row(s) still hold plaintext credentials.`);
}

main()
  .catch((err) => {
    console.error('seal-secrets failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void db.$disconnect());
