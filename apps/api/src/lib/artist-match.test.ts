import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalArtistKey } from './artist-match';

test('canonicalArtistKey matches Persian and Finglish spellings', () => {
  assert.equal(canonicalArtistKey('شادمهر'), canonicalArtistKey('Shadmehr'));
  assert.equal(canonicalArtistKey('شادمهر عقیلی'), canonicalArtistKey('Shadmehr Aghili'));
  assert.equal(canonicalArtistKey('محسن چاوشی'), canonicalArtistKey('Mohsen Chavoshi'));
});

test('canonicalArtistKey normalizes DJ prefixes and Arabic glyphs', () => {
  assert.equal(canonicalArtistKey('DJ Aligator'), canonicalArtistKey('Aligator'));
  assert.equal(canonicalArtistKey('علي'), canonicalArtistKey('علی'));
});
