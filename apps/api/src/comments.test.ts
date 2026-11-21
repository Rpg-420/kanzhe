import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateComment, commentPage, COMMENT_MAX_AT_SECONDS, COMMENT_MAX_LENGTH } from './comments';

/**
 * Pure validation for timed comments (no database). The interesting decisions
 * are the trim, the length ceiling, the integer/negative check and the clamp —
 * a comment must never point past the end of the track it annotates.
 */
test('comment pages expose a cursor only when another bounded page exists', () => {
  const rows = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  assert.deepEqual(commentPage(rows, 2), { rows: [{ id: 'c1' }, { id: 'c2' }], nextCursor: 'c2' });
  assert.deepEqual(commentPage(rows.slice(0, 2), 2), { rows: [{ id: 'c1' }, { id: 'c2' }], nextCursor: null });
  assert.deepEqual(commentPage([], 100), { rows: [], nextCursor: null });
});

test('the body is trimmed before it is stored', () => {
  const result = validateComment({ atSeconds: 12, body: '  سلام دنیا  ' }, 200);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.body, 'سلام دنیا');
});

test('an empty or whitespace-only body is refused', () => {
  for (const body of ['', '   ', '\n\t ']) {
    const result = validateComment({ atSeconds: 1, body }, 200);
    assert.equal(result.ok, false, JSON.stringify(body));
    assert.match(!result.ok ? result.error : '', /empty/);
  }
});

test('a body longer than the ceiling is refused, one at the ceiling is fine', () => {
  const long = validateComment({ atSeconds: 1, body: 'x'.repeat(COMMENT_MAX_LENGTH + 1) }, 200);
  assert.equal(long.ok, false);
  assert.match(!long.ok ? long.error : '', /300/);

  const atLimit = validateComment({ atSeconds: 1, body: 'x'.repeat(COMMENT_MAX_LENGTH) }, 200);
  assert.equal(atLimit.ok, true);
});

test('atSeconds must be a whole, non-negative number', () => {
  for (const atSeconds of [-1, 1.5, Number.NaN, '30', null, undefined]) {
    const result = validateComment({ atSeconds, body: 'ok' }, 200);
    assert.equal(result.ok, false, String(atSeconds));
  }
  const negative = validateComment({ atSeconds: -5, body: 'ok' }, 200);
  assert.match(!negative.ok ? negative.error : '', /negative/);
});

test('atSeconds is clamped to the measured track duration', () => {
  const result = validateComment({ atSeconds: 9_999, body: 'outro' }, 180);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.atSeconds, 180);

  const inside = validateComment({ atSeconds: 42, body: 'drop' }, 180);
  assert.equal(inside.ok && inside.atSeconds, 42);
});

test('an unknown duration (0) allows up to a day, not more', () => {
  const allowed = validateComment({ atSeconds: 5_000, body: 'somewhere' }, 0);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.ok && allowed.atSeconds, 5_000);

  const clamped = validateComment({ atSeconds: COMMENT_MAX_AT_SECONDS + 60, body: 'past the end' }, 0);
  assert.equal(clamped.ok && clamped.atSeconds, COMMENT_MAX_AT_SECONDS);
});

test('a non-text body is refused instead of being coerced', () => {
  for (const body of [42, null, { text: 'hi' }, ['hi']]) {
    const result = validateComment({ atSeconds: 1, body }, 200);
    assert.equal(result.ok, false, String(body));
  }
});

test('the length limit counts characters, not UTF-16 code units', () => {
  const emoji = '🎵'.repeat(300); // 600 UTF-16 units, 300 characters
  const result = validateComment({ atSeconds: 1, body: emoji }, 200);
  assert.equal(result.ok, true);
  const tooLong = validateComment({ atSeconds: 1, body: '🎵'.repeat(301) }, 200);
  assert.equal(tooLong.ok, false);
});
