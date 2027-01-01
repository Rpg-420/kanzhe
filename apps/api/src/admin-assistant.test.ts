import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BACKUP_STALE_MS, buildAssistant } from './admin-assistant';

const NOW = Date.parse('2026-03-21T12:00:00.000Z');

test('an empty snapshot is healthy', () => {
  const out = buildAssistant({}, NOW);
  assert.deepEqual(out.items, []);
  assert.equal(out.healthy, true);
  assert.equal(out.generatedAt, '2026-03-21T12:00:00.000Z');
});

test('items are ordered bad, warn, info and carry counts', () => {
  const out = buildAssistant({
    maintenanceActive: true,
    failedJobs: 2,
    failedDownloads: 1,
    openReports: 4,
    pendingApprovals: 3,
    pendingIngest: 5,
  }, NOW);
  assert.deepEqual(out.items.map((i) => i.id), [
    'jobs', 'downloads', 'maintenance', 'reports', 'approvals', 'ingest',
  ]);
  assert.equal(out.items.find((i) => i.id === 'jobs')?.severity, 'bad');
  assert.equal(out.items.find((i) => i.id === 'jobs')?.count, 2);
  assert.equal(out.items.find((i) => i.id === 'ingest')?.severity, 'info');
  assert.equal(out.healthy, false);
});

test('zero counts and unknown modules produce no items', () => {
  const out = buildAssistant({
    maintenanceActive: false,
    failedJobs: 0,
    failedDownloads: 0,
    openReports: 0,
    pendingApprovals: 0,
    pendingIngest: 0,
  }, NOW);
  assert.deepEqual(out.items, []);
});

test('backups: none and stale warn, fresh is quiet', () => {
  assert.deepEqual(buildAssistant({ backupCount: 0 }, NOW).items.map((i) => i.id), ['backup-none']);
  assert.deepEqual(buildAssistant({ backupCount: 2, latestBackupAt: null }, NOW).items.map((i) => i.id), ['backup-stale']);
  assert.deepEqual(
    buildAssistant({ backupCount: 2, latestBackupAt: new Date(NOW - BACKUP_STALE_MS - 1).toISOString() }, NOW).items.map((i) => i.id),
    ['backup-stale'],
  );
  assert.deepEqual(
    buildAssistant({ backupCount: 2, latestBackupAt: new Date(NOW - 3600_000).toISOString() }, NOW).items,
    [],
  );
});


test('catalogue gaps become actionable assistant items', () => {
  const out = buildAssistant({ unverifiedStream: 12, noCover: 4 }, NOW);
  assert.deepEqual(out.items.map((i) => i.id), ['catalogue-unverified', 'catalogue-covers']);
  assert.equal(out.items[0].severity, 'warn');
  assert.equal(out.items[0].href, '/admin/health');
  assert.equal(out.items[0].count, 12);
  assert.equal(out.items[1].severity, 'info');
  assert.equal(out.items[1].count, 4);
  assert.deepEqual(buildAssistant({ unverifiedStream: 0, noCover: 0 }, NOW).items, []);
});
