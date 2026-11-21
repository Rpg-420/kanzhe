import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigestText } from './maintenance';

test('buildDigestText reports an empty week honestly', () => {
  assert.match(buildDigestText([]), /ثبت نشد/);
});

test('buildDigestText ranks queries and caps the list at ten', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ query: `q${i}`, count: 12 - i }));
  const text = buildDigestText(rows);
  assert.match(text, /q0 \(12×\)/);
  assert.match(text, /q9/);
  assert.equal(text.includes('q10'), false);
});
