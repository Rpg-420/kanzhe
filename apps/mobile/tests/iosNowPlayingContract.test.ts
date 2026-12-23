import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// This is a source-contract test: Swift/iOS cannot be compiled on the Linux CI
// host. It guards the race and stale-artwork regressions that this plugin fixes.
const source = readFileSync(path.join(__dirname, '../plugins/withIosNowPlaying.js'), 'utf8');

test('iOS now-playing serializes state and drops stale artwork downloads', () => {
  assert.match(source, /private var artworkGeneration = 0/);
  assert.match(source, /func updateNowPlaying[\s\S]*?DispatchQueue\.main\.async \{ \[weak self\] in/);
  assert.match(source, /self\.artworkGeneration \+= 1/);
  assert.match(source, /self\.artworkGeneration == generation/);
  assert.match(source, /self\.lastCoverUrl == urlStr/);
  assert.match(source, /scheme == "http" \|\| scheme == "https"/);
  assert.match(source, /self\.nowPlayingInfo\.removeValue\(forKey: MPMediaItemPropertyArtwork\)/);
  assert.match(source, /clearNotification[\s\S]*?self\.artworkGeneration \+= 1[\s\S]*?nowPlayingInfo = nil/);
  assert.doesNotMatch(source, /guard let self = self, let data = data, let img = UIImage\(data: data\), self\.lastCoverUrl == urlStr/);
});
