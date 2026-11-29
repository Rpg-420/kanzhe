import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildM3U } from './playlist-export';

test('buildM3U emits the extended header and one EXTINF per entry', () => {
  const m3u = buildM3U([
    { title: 'Song', artistName: 'Singer', duration: 123.4, streamUrl: 'https://cdn/x.mp3' },
    { title: 'Other', artistName: 'Band', duration: 0, streamUrl: 'https://cdn/y.mp3' },
  ]);
  assert.equal(
    m3u,
    '#EXTM3U\n'
    + '#EXTINF:123,Singer - Song\nhttps://cdn/x.mp3\n'
    + '#EXTINF:0,Band - Other\nhttps://cdn/y.mp3\n',
  );
});

test('buildM3U keeps an empty playlist a valid empty M3U', () => {
  assert.equal(buildM3U([]), '#EXTM3U\n');
});

test('newlines in titles or URLs cannot forge extra entries', () => {
  const m3u = buildM3U([
    { title: 'evil\r\n#EXTINF:999,fake', artistName: 'A\nB', duration: -5, streamUrl: 'https://cdn/x.mp3\r\nhttps://evil' },
  ]);
  const lines = m3u.trimEnd().split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[1], '#EXTINF:0,A B - evil #EXTINF:999,fake');
  assert.equal(lines[2], 'https://cdn/x.mp3 https://evil');
});
test('a non-finite duration never leaks NaN into EXTINF', () => {
  const m3u = buildM3U([
    { title: 'T', artistName: 'A', duration: Number.NaN, streamUrl: 'https://cdn/x.mp3' },
    { title: 'U', artistName: 'B', duration: Number.POSITIVE_INFINITY, streamUrl: 'https://cdn/y.mp3' },
  ]);
  const lines = m3u.trimEnd().split('\n');
  assert.equal(lines[1], '#EXTINF:0,A - T');
  assert.equal(lines[3], '#EXTINF:0,B - U');
});
