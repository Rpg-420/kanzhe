import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { BACKUP_TABLES, BACKUP_EXCLUDED_MODELS } from './backup';

// Offline coverage invariant: the snapshot used to cover 13 of 29 models, so a
// restore "succeeded" while silently losing profiles, collaborators, follows
// and the quality ladder. This test fails the moment a new Prisma model is
// neither snapshotted nor deliberately excluded.
test('every Prisma model is snapshotted or deliberately excluded', () => {
  const models = Prisma.dmmf.datamodel.models.map((m) => m.name);
  const covered = new Set<string>(BACKUP_TABLES.map(([model]) => model));
  const excluded = new Set<string>(BACKUP_EXCLUDED_MODELS);

  const missing = models.filter((m) => !covered.has(m) && !excluded.has(m));
  assert.deepEqual(missing, [], `add new models to BACKUP_TABLES or BACKUP_EXCLUDED_MODELS: ${missing.join(', ')}`);

  // No stale names on either side (a typo would hide a table from the check).
  for (const name of [...covered, ...excluded]) {
    assert.ok(models.includes(name), `unknown model in backup coverage: ${name}`);
  }

  // Snapshot keys must be unique — a duplicate would overwrite a table.
  const keys = BACKUP_TABLES.map(([, key]) => key);
  assert.equal(new Set(keys).size, keys.length);
});

test('credential and ephemeral-room models stay excluded', () => {
  const excluded = new Set<string>(BACKUP_EXCLUDED_MODELS);
  for (const name of ['Session', 'ApiKey', 'Room', 'RoomMember', 'RoomQueueItem', 'RoomMessage']) {
    assert.ok(excluded.has(name), `${name} must never be snapshotted`);
  }
});
