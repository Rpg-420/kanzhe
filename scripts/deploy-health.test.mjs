import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('deploy health rejects absent/unhealthy/stopped containers and empty expectation', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kanzhe-health-'));
  const helper = path.resolve('scripts/container-health.sh');
  await fs.writeFile(path.join(dir, 'docker'), '#!/bin/sh\ncase "$FIXTURE" in absent) exit 1;; *) printf "%s\\n" "$FIXTURE";; esac\n', { mode: 0o700 });
  try {
    for (const [state, expected] of [['true healthy', 0], ['true unhealthy', 1], ['false healthy', 1], ['true starting', 1], ['absent', 1], ['', 1]]) {
      const result = spawnSync('bash', [helper, 'music-api-1', 'music-web-1'], { env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, FIXTURE: state } });
      assert.equal(result.status, expected, state);
    }
    assert.notEqual(spawnSync('bash', [helper]).status, 0);
  } finally { await fs.rm(dir, { recursive: true }); }
});
