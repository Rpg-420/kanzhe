import { test } from 'node:test';
import assert from 'node:assert/strict';
import { banActive } from './auth';
import { adminStepUp, can, STEP_UP_REQUIRED } from './acl';
import { maintenanceStateFromConfig, normalizeMaintenanceMode } from './maintenance-mode';
import { maskAuditEmail, maskAuditPhone, redactAuditEntry, redactAuditValue } from './audit';

test('banActive respects permanent bans, expiry and missing timestamps', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  assert.equal(banActive({}, now), false);
  assert.equal(banActive({ bannedAt: null, banExpiresAt: null }, now), false);
  assert.equal(banActive({ bannedAt: new Date(now - 1000), banExpiresAt: null }, now), true);
  assert.equal(banActive({ bannedAt: new Date(now - 1000), banExpiresAt: new Date(now + 1000) }, now), true);
  assert.equal(banActive({ bannedAt: new Date(now - 5000), banExpiresAt: new Date(now - 1000) }, now), false);
  // Exactly at the expiry boundary the ban is over.
  assert.equal(banActive({ bannedAt: new Date(now - 5000), banExpiresAt: new Date(now) }, now), false);
});

test('adminStepUp exempts API keys without touching the database', async () => {
  // An apiKey has no interactive password/TOTP, so it never needs step-up.
  assert.equal(await adminStepUp({ id: 'any', kind: 'apiKey' }, null), true);
  // The 403 body the panel keys off is stable.
  assert.equal(STEP_UP_REQUIRED.code, 'step_up_required');
  assert.ok(STEP_UP_REQUIRED.error.length > 0);
});

test('moderation module grants editors and moderators write, viewers read only', () => {
  assert.equal(can('editor', 'moderation', 'read'), true);
  assert.equal(can('editor', 'moderation', 'write'), true);
  assert.equal(can('moderator', 'moderation', 'read'), true);
  assert.equal(can('moderator', 'moderation', 'write'), true);
  assert.equal(can('viewer', 'moderation', 'read'), true);
  assert.equal(can('viewer', 'moderation', 'write'), false);
  assert.equal(can('user', 'moderation', 'read'), false);
  // Moderators lost the whole `users` module; they keep read on audit/analytics.
  assert.equal(can('moderator', 'users', 'read'), false);
  assert.equal(can('moderator', 'users', 'write'), false);
  assert.equal(can('moderator', 'audit', 'read'), true);
  assert.equal(can('moderator', 'analytics', 'read'), true);
});

test('maintenance config opens and closes a window from the panel values', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const env: Record<string, string | undefined> = {};
  assert.equal(normalizeMaintenanceMode('readonly'), 'readonly');
  assert.equal(normalizeMaintenanceMode(' FULL '), 'full');
  assert.equal(normalizeMaintenanceMode('nonsense'), 'off');
  assert.equal(normalizeMaintenanceMode(undefined), 'off');

  // mode off falls back to env (empty here) -> inactive.
  assert.equal(maintenanceStateFromConfig({ mode: 'off' }, now, env).active, false);

  // Active window with a future end.
  const active = maintenanceStateFromConfig(
    {
      mode: 'readonly',
      from: new Date(now - 60_000).toISOString(),
      until: new Date(now + 120_000).toISOString(),
      message: 'به‌روزرسانی',
    },
    now,
    env,
  );
  assert.equal(active.active, true);
  assert.equal(active.mode, 'readonly');
  assert.equal(active.message, 'به‌روزرسانی');
  assert.equal(active.retryAfterSeconds, 120);

  // A window that already ended is inactive.
  const ended = maintenanceStateFromConfig(
    { mode: 'full', until: new Date(now - 1000).toISOString() },
    now,
    env,
  );
  assert.equal(ended.active, false);
  assert.equal(ended.mode, 'full');

  // A window that has not started yet is inactive.
  const future = maintenanceStateFromConfig(
    { mode: 'full', from: new Date(now + 60_000).toISOString(), until: new Date(now + 120_000).toISOString() },
    now,
    env,
  );
  assert.equal(future.active, false);

  // Missing `until` never opens a window, even with a mode set.
  assert.equal(maintenanceStateFromConfig({ mode: 'full', until: '' }, now, env).active, false);
});

test('audit redaction hides secrets and masks personal data', () => {
  assert.equal(maskAuditEmail('ali@example.com'), 'a***@example.com');
  assert.equal(maskAuditEmail('not-an-email'), 'not-an-email');
  assert.equal(maskAuditEmail(null), null);
  assert.equal(maskAuditPhone('+989121234567'), '+989•••67');
  assert.equal(maskAuditPhone('123'), '•••');

  const redacted = redactAuditValue({
    password: 'p@ss',
    passwordHash: '$2b$...',
    totpSecret: 'SEED',
    refreshToken: 'tok',
    apiKey: 'kanzhe_x',
    nested: { resetCode: '123456', email: 'ali@example.com', phoneNumber: '+989121234567' },
    list: [{ accessToken: 't' }, 'plain'],
    when: new Date('2026-01-01T00:00:00Z'),
    count: 3,
  }) as Record<string, any>;

  for (const key of ['password', 'passwordHash', 'totpSecret', 'refreshToken', 'apiKey']) {
    assert.equal(redacted[key], '[redacted]', key);
  }
  assert.equal(redacted.nested.resetCode, '[redacted]');
  assert.equal(redacted.nested.email, 'a***@example.com');
  assert.equal(redacted.nested.phoneNumber, '+989•••67');
  assert.equal(redacted.list[0].accessToken, '[redacted]');
  assert.equal(redacted.list[1], 'plain');
  assert.equal(redacted.when, '2026-01-01T00:00:00.000Z');
  assert.equal(redacted.count, 3);

  // Deep nesting is cut off rather than expanded forever.
  let deep: any = { value: 'secret' };
  for (let i = 0; i < 12; i++) deep = { child: deep };
  assert.equal(JSON.stringify(redactAuditValue(deep)).includes('secret'), false);

  const entry = redactAuditEntry({
    actorEmail: 'ali@example.com',
    before: { email: 'old@example.com' },
    after: { passwordHash: 'x' },
    meta: { totpSecret: 'y' },
  });
  assert.equal(entry.actorEmail, 'a***@example.com');
  assert.equal((entry.before as any).email, 'o***@example.com');
  assert.equal((entry.after as any).passwordHash, '[redacted]');
  assert.equal((entry.meta as any).totpSecret, '[redacted]');
});