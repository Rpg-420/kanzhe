import test from 'node:test';
import assert from 'node:assert/strict';
import { homeFocus } from '../src/home-focus';

const all = { radio: true, liked: true, recent: true, latest: true };

test('restores the chosen home source, falling back while personal data loads', () => {
  assert.equal(homeFocus('liked', { ...all, liked: false }), 'radio');
  assert.equal(homeFocus('liked', all), 'liked');
  assert.equal(homeFocus('recent', all), 'recent');
  assert.equal(homeFocus('latest', all), 'latest');
});

test('an unknown preference cannot select an unavailable source', () => {
  assert.equal(homeFocus('constructor', all), 'radio');
  assert.equal(homeFocus(null, { ...all, radio: false }), 'latest');
  assert.equal(homeFocus('radio', { radio: false, liked: false, recent: false, latest: false }), null);
});
