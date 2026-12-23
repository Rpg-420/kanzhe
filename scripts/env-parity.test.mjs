import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentedVars, usedVars, findMissing, SYSTEM_ENV } from './env-parity.mjs';

test('documentedVars reads active and commented KEY= lines', () => {
  const doc = documentedVars('PORT=4001\n# DEEP_KEY=\n# comment without equals\nMEDIA_HOT_ENABLED=\n');
  assert.deepEqual([...doc].sort(), ['DEEP_KEY', 'MEDIA_HOT_ENABLED', 'PORT']);
});

test('usedVars finds process.env, bracket access and envNumber but ignores comments', () => {
  const src = `
    // process.env.COMMENTED_ONLY is prose
    /* process.env.BLOCK_ONLY too */
    const a = process.env.REAL_ONE;
    const b = process.env["REAL_TWO"];
    const c = envNumber('REAL_THREE');
    const d = process.env.NODE_ENV; // platform var, not config
    const url = 'https://x/api';
  `;
  const vars = [...usedVars(src)].sort();
  assert.deepEqual(vars, ['REAL_ONE', 'REAL_THREE', 'REAL_TWO']);
  assert.ok(SYSTEM_ENV.has('NODE_ENV'));
});

test('findMissing reports only undocumented names, sorted by name', () => {
  const used = new Map([['B_VAR', 'scripts/b.mjs'], ['A_VAR', 'scripts/a.mjs'], ['DOCUMENTED', 'apps/api/src/x.ts']]);
  const missing = findMissing(used, new Set(['DOCUMENTED']));
  assert.deepEqual(missing, [['A_VAR', 'scripts/a.mjs'], ['B_VAR', 'scripts/b.mjs']]);
});
