import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCES,
  rjStream,
  stripQuality,
  songKey,
  bitrateOf,
  splitArtistTitle,
  extractMp3s,
  extractPostLinks,
  guessFormat,
  pickBestVariant,
  parseRadioJavanPost,
  ogImage,
  safeDecode,
} from './index';

test('the registry is well-formed and key-unique', () => {
  assert.ok(SOURCES.length >= 5);
  const keys = SOURCES.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const s of SOURCES) {
    assert.match(s.listUrl, /^https:\/\//);
    assert.match(s.baseUrl, /^https:\/\//);
    assert.ok(s.strategy === 'inline' || s.strategy === 'posts');
    if (s.strategy === 'posts') assert.ok(s.postLinkFilter, `${s.key} needs a filter`);
  }
});

test('rjStream is the measured deterministic 320 path', () => {
  assert.equal(rjStream('abc-123'), 'https://host2.rjmedia-content.app/media/mp3/abc-123/mp3_320.mp3');
});

test('stripQuality drops [..]/(..) decorations and collapses space', () => {
  assert.equal(stripQuality('Song [128] (2024)  Name'), 'Song Name');
});

test('songKey decodes, strips the extension and lowercases', () => {
  assert.equal(songKey('https://x/a/Singer%20-%20Song%20%5B320%5D.mp3'), 'singer - song');
});

test('bitrateOf reads the quality tag and defaults to 320', () => {
  assert.equal(bitrateOf('a-64].mp3'), 64);
  assert.equal(bitrateOf('a-(64).mp3'), 64);
  assert.equal(bitrateOf('a-128.mp3'), 128);
  assert.equal(bitrateOf('a-320.mp3'), 320);
  assert.equal(bitrateOf('mystery.mp3'), 320);
});

test('splitArtistTitle splits on the first dash, else calls it Unknown Artist', () => {
  assert.deepEqual(splitArtistTitle('A - B - C'), { artist: 'A', title: 'B - C' });
  assert.deepEqual(splitArtistTitle('OnlyTitle'), { artist: 'Unknown Artist', title: 'OnlyTitle' });
});

test('extractMp3s de-duplicates and keeps first-seen order', () => {
  const html = `<a href="https://a/x.mp3">1</a><a href="https://b/y.mp3">2</a><a href="https://a/x.mp3">3</a>`;
  assert.deepEqual(extractMp3s(html), ['https://a/x.mp3', 'https://b/y.mp3']);
});

test('extractPostLinks resolves relatives, stays same-origin and drops assets', () => {
  const html = `
    <a href="/song/one/">one</a>
    <a href="https://evil.example/song/two/">two</a>
    <a href="/song/three/">three</a>
    <a href="/img/cover.jpg">img</a>
    <a href="/style.css">css</a>`;
  const links = extractPostLinks(html, /\/song\//, 'https://site.example');
  assert.deepEqual(links, ['https://site.example/song/one/', 'https://site.example/song/three/']);
});

test('extractPostLinks without a filter keeps every same-origin link', () => {
  const links = extractPostLinks(`<a href="/a">a</a>`, undefined, 'https://site.example');
  assert.deepEqual(links, ['https://site.example/a']);
});

test('guessFormat reads the extension and defaults to mp3', () => {
  assert.equal(guessFormat('https://x/a.m4a'), 'm4a');
  assert.equal(guessFormat('https://x/a.mp3?token=1'), 'mp3');
  assert.equal(guessFormat('https://x/stream'), 'mp3');
});

test('pickBestVariant chooses the highest bitrate and tolerates empty input', () => {
  assert.deepEqual(
    pickBestVariant(['https://x/a-64].mp3', 'https://x/b-320.mp3', 'https://x/c-128.mp3']),
    { url: 'https://x/b-320.mp3', bitrate: 320 },
  );
  assert.equal(pickBestVariant([]), null);
});

test('parseRadioJavanPost reads slug/title/artist/cover from the page', () => {
  const html = `
    <meta property="og:title" content="Song Name by The Artist" />
    <meta property="og:image" content="https://cdn/cover.jpg" />`;
  assert.deepEqual(parseRadioJavanPost(html, 'https://play.radiojavan.com/song/song-name'), {
    slug: 'song-name',
    title: 'Song Name',
    artist: 'The Artist',
    cover: 'https://cdn/cover.jpg',
  });
});

test('parseRadioJavanPost falls back to the artist page when og:title has no "by"', () => {
  const html = `
    <meta property="og:title" content="Standalone" />
    <a href="https://play.radiojavan.com/artist/Some+Artist">a</a>`;
  const post = parseRadioJavanPost(html, 'https://play.radiojavan.com/song/standalone');
  assert.equal(post?.artist, 'Some Artist');
  assert.equal(post?.title, 'Standalone');
});

test('parseRadioJavanPost returns null for a non-song URL', () => {
  assert.equal(parseRadioJavanPost('<html></html>', 'https://play.radiojavan.com/artist/x'), null);
});

test('ogImage extracts the OpenGraph image', () => {
  assert.equal(ogImage('<meta property="og:image" content="https://cdn/a.png" />'), 'https://cdn/a.png');
  assert.equal(ogImage('<html></html>'), undefined);
});

test('safeDecode falls back to the raw string on broken escapes', () => {
  assert.equal(safeDecode('Singer%20-%20Song'), 'Singer - Song');
  assert.equal(safeDecode('100%'), '100%');
  assert.equal(safeDecode('%E0%A4%A'), '%E0%A4%A');
});

test('songKey survives literal percent signs in filenames', () => {
  assert.equal(songKey('https://x/100%25.mp3'), '100%');
  assert.equal(songKey('https://x/100%.mp3'), '100%');
});

test('bitrateOf and pickBestVariant tolerate malformed escapes', () => {
  assert.equal(bitrateOf('https://x/100%.mp3'), 320);
  assert.deepEqual(pickBestVariant(['https://x/100%.mp3']), { url: 'https://x/100%.mp3', bitrate: 320 });
});

test('parseRadioJavanPost artist fallback tolerates percent signs', () => {
  const mk = (artist: string) => `
    <meta property="og:title" content="Standalone" />
    <a href="https://play.radiojavan.com/artist/${artist}">a</a>`;
  assert.equal(parseRadioJavanPost(mk('100%25'), 'https://play.radiojavan.com/song/x')?.artist, '100%');
  assert.equal(parseRadioJavanPost(mk('100%'), 'https://play.radiojavan.com/song/x')?.artist, '100%');
});
