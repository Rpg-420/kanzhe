import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countReactions, isReactionKind, REACTION_KINDS } from './reactions';

test('countReactions counts each kind and omits absent ones', () => {
  assert.deepEqual(countReactions([]), {});
  assert.deepEqual(
    countReactions([{ kind: 'heart' }, { kind: 'fire' }, { kind: 'heart' }]),
    { heart: 2, fire: 1 },
  );
});

test('isReactionKind only accepts the declared set', () => {
  for (const kind of REACTION_KINDS) assert.equal(isReactionKind(kind), true);
  for (const bad of ['love', '', null, 3, undefined]) assert.equal(isReactionKind(bad), false);
});
