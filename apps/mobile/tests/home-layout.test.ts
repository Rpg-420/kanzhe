import test from 'node:test';
import assert from 'node:assert/strict';
import { homeLayoutSections, parseHomeLayout, toggleHomeSection } from '../src/home-layout';

test('home layout ignores unknown and malformed preferences', () => {
  assert.deepEqual(parseHomeLayout(null), { hidden: [] });
  assert.deepEqual(parseHomeLayout('not json'), { hidden: [] });
  assert.deepEqual(parseHomeLayout(JSON.stringify({ hidden: ['latest', 'unknown', 'latest'] })), { hidden: ['latest'] });
  assert.deepEqual(parseHomeLayout(JSON.stringify({ hidden: 'latest' })), { hidden: [] });
});

test('home layout toggles every section without losing valid choices', () => {
  let layout = parseHomeLayout(null);
  for (const id of homeLayoutSections) {
    layout = toggleHomeSection(layout, id);
    assert.ok(layout.hidden.includes(id));
  }
  assert.equal(layout.hidden.length, homeLayoutSections.length);
  layout = toggleHomeSection(layout, 'moods');
  assert.equal(layout.hidden.includes('moods'), false);
  assert.equal(layout.hidden.length, homeLayoutSections.length - 1);
});
