import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const base = new URL('../android/app/src/main/java/ir/jamiomusic/mobile/', import.meta.url);
const service = readFileSync(new URL('KanzhePlaybackService.kt', base), 'utf8');
const bridge = readFileSync(new URL('JamioMediaModule.kt', base), 'utf8');

test('service owns a Media3 playlist, policy, and atomic state bridge', () => {
  assert.match(service, /setMediaSources\(/);
  assert.match(service, /repeatMode\s*=/);
  assert.match(service, /shuffleModeEnabled\s*=/);
  assert.match(service, /setPauseAtEndOfMediaItems\(/);
  assert.match(service, /fun stateSnapshot\(/);
  assert.match(bridge, /fun audioPlayQueue\(/);
  assert.match(bridge, /fun audioUpdateQueue\(/);
  assert.match(bridge, /fun audioState\(/);
});

test('native HTTP path uses hop-scoped credentials rather than global request properties', () => {
  assert.match(service, /OriginScopedDataSource/);
  assert.doesNotMatch(service, /setDefaultRequestProperties/);
  const transport = readFileSync(new URL('OriginScopedDataSource.kt', base), 'utf8');
  assert.match(transport, /instanceFollowRedirects = false/);
  assert.match(transport, /sameOrigin\(target, origin\)/);
  assert.match(transport, /Insecure media redirect/);
});
