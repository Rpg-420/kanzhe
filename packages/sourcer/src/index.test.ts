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
import {
  CircuitBreaker,
  CircuitBreakerRegistry,
  CircuitOpenError,
} from './circuit-breaker';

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

/* ── circuit breaker ─────────────────────────────────────────────────── */

/** Controllable clock so cooldown / half-open timing tests are deterministic. */
function fakeClock(start = 1_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => { t += ms; },
  };
}

test('breaker stays closed until the failure threshold, then trips open', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 1_000, now: clock.now });
  assert.equal(cb.state(), 'closed');
  assert.equal(cb.tryAcquire(), true);
  cb.recordFailure();
  assert.equal(cb.state(), 'closed');
  cb.recordFailure();
  assert.equal(cb.state(), 'closed');
  cb.recordFailure();
  assert.equal(cb.state(), 'open');
  assert.equal(cb.tryAcquire(), false);
});

test('a success while closed resets the consecutive failure count', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 1_000, now: clock.now });
  cb.recordFailure();
  cb.recordSuccess();
  cb.recordFailure();
  assert.equal(cb.state(), 'closed');
});

test('after the cooldown the breaker is half-open and admits exactly one probe', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  cb.recordFailure();
  assert.equal(cb.state(), 'open');
  clock.advance(999);
  assert.equal(cb.state(), 'open');
  assert.equal(cb.tryAcquire(), false);
  clock.advance(1);
  assert.equal(cb.state(), 'half-open');
  assert.equal(cb.tryAcquire(), true);
  assert.equal(cb.tryAcquire(), false);
});

test('a successful half-open probe closes the breaker', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 500, now: clock.now });
  cb.recordFailure();
  clock.advance(500);
  assert.equal(cb.tryAcquire(), true);
  cb.recordSuccess();
  assert.equal(cb.state(), 'closed');
  assert.equal(cb.failureCount, 0);
  assert.equal(cb.tryAcquire(), true);
});

test('a failed half-open probe reopens with a fresh cooldown', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 500, now: clock.now });
  cb.recordFailure();
  clock.advance(500);
  assert.equal(cb.tryAcquire(), true);
  clock.advance(2_000);
  cb.recordFailure();
  assert.equal(cb.state(), 'open');
  assert.equal(cb.tryAcquire(), false);
  clock.advance(499);
  assert.equal(cb.tryAcquire(), false);
  clock.advance(1);
  assert.equal(cb.state(), 'half-open');
});

test('reset returns an open breaker to closed immediately', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 10_000, now: clock.now });
  cb.recordFailure();
  assert.equal(cb.state(), 'open');
  cb.reset();
  assert.equal(cb.state(), 'closed');
  assert.equal(cb.failureCount, 0);
  assert.equal(cb.tryAcquire(), true);
});

test('the registry keeps one independent breaker per source key', () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  const a = registry.for('tehranmusic');
  assert.equal(registry.for('tehranmusic'), a, 'for() is stable per key');
  assert.notEqual(registry.for('mifamusic'), a);
  a.recordFailure();
  assert.equal(a.state(), 'open');
  assert.equal(registry.for('mifamusic').state(), 'closed');
  registry.reset('tehranmusic');
  assert.equal(a.state(), 'closed');
  assert.deepEqual(registry.snapshot(), {
    tehranmusic: { state: 'closed', failures: 0 },
    mifamusic: { state: 'closed', failures: 0 },
  });
});

test('execute runs the operation when allowed and throws CircuitOpenError when blocked', async () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ key: 'nex1music', failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  await cb.execute(async () => { calls += 1; throw new Error('boom'); }).catch(() => null);
  assert.equal(calls, 1);
  assert.equal(cb.state(), 'open');
  await assert.rejects(
    cb.execute(() => { calls += 1; return 'ok'; }),
    (err: unknown) => {
      assert.ok(err instanceof CircuitOpenError, 'expected CircuitOpenError');
      const openErr = err as CircuitOpenError;
      assert.equal(openErr.key, 'nex1music');
      assert.equal(openErr.retryAfterMs, 1_000);
      return true;
    },
  );
  assert.equal(calls, 1, 'the blocked operation never ran');
});

/* ── fixture-based parser contract tests ───────────────────────────────────
 * Recorded HTML snippets kept as string constants — no live network, ever.
 * They lock down the contract the ingest runners rely on: inline sources yield
 * distinct MP3s, post sources yield same-origin article links, and each post
 * page resolves to one best-bitrate track identity.
 */

const TEHRANMUSIC_LIST = `
<html><body>
  <div class="item"><a href="https://dl.mytehranmusic.com/1399/Artist%20One%20-%20Song%20One%20%5B320%5D.mp3">320</a></div>
  <div class="item"><a href="https://dl.mytehranmusic.com/1399/Artist%20One%20-%20Song%20One%20%5B128%5D.mp3">128</a></div>
  <div class="item"><a href="https://dl.mytehranmusic.com/1399/Artist%20Two%20-%20Song%20Two%20%5B128%5D.mp3">128</a></div>
  <a href="/wp-content/cover.jpg">cover</a>
</body></html>`;

const MIFA_LIST = `
<html><body>
  <a href="https://cdn.mifa-music.ir/Track%20-%20Alpha%20(128).mp3">128</a>
  <a href="https://cdn.mifa-music.ir/Track%20-%20Alpha%20(320).mp3">320</a>
  <a href="https://cdn.mifa-music.ir/Other%20-%20Beta%20(64).mp3">64</a>
</body></html>`;

const NEX1_LIST = `
<html><body>
  <a href="https://nex1music.com/2024/05/song-alpha/">a</a>
  <a href="/2024/05/song-beta/">b</a>
  <a href="https://nex1music.com/wp-content/uploads/cover.jpg">img</a>
  <a href="https://evil.example/nex1music.com/fake/">evil</a>
  <a href="https://nex1music.com/2024/05/song-alpha/">dup</a>
</body></html>`;

const NEX1_POST = `
<html><head><meta property="og:image" content="https://nex1music.com/wp-content/uploads/cover.jpg"></head><body>
  <a href="https://dl.nex1music.com/2024/Artist%20Three%20-%20Song%20Three%20%5B320%5D.mp3">320</a>
  <a href="https://dl.nex1music.com/2024/Artist%20Three%20-%20Song%20Three%20%5B128%5D.mp3">128</a>
</body></html>`;

const IRMUSIC_LIST = `
<html><body>
  <a href="https://ir-music.ir/4821/song-one/">1</a>
  <a href="https://ir-music.ir/4822/song-two/">2</a>
  <a href="https://ir-music.ir/category/pop/">cat</a>
  <a href="https://ir-music.ir/4821/song-one/">dup</a>
</body></html>`;

const IRMUSIC_POST = `
<html><body>
  <a href="https://dl.ir-music.ir/4821/Artist%20Four%20-%20Song%20Four%20%5B128%5D.mp3">128</a>
  <a href="https://dl.ir-music.ir/4821/Artist%20Four%20-%20Song%20Four.mp3">full</a>
</body></html>`;

const RJ_LIST = `
<html><body>
  <a href="https://play.radiojavan.com/song/baran-baroon/">baran</a>
  <a href="https://play.radiojavan.com/song/shab-haye-sard/">shab</a>
  <a href="https://play.radiojavan.com/artist/hamid-hami/">artist</a>
  <a href="https://play.radiojavan.com/song/baran-baroon/">dup</a>
</body></html>`;

const RJ_POST = `
<html><head>
  <meta property="og:title" content="Baran - Single by Hamid Hami">
  <meta name="og:image" content="https://cdn.rjmedia-content.app/covers/baran.jpg">
</head><body>
  <a href="https://play.radiojavan.com/artist/Hamid+Hami">hamid</a>
</body></html>`;

const FIXTURES: Record<string, { listing: string; post?: string }> = {
  tehranmusic: { listing: TEHRANMUSIC_LIST },
  mifamusic: { listing: MIFA_LIST },
  nex1music: { listing: NEX1_LIST, post: NEX1_POST },
  irmusic: { listing: IRMUSIC_LIST, post: IRMUSIC_POST },
  radiojavan: { listing: RJ_LIST, post: RJ_POST },
};

test('every registered source has recorded HTML and its strategy finds candidates', () => {
  for (const source of SOURCES) {
    const fixture = FIXTURES[source.key];
    assert.ok(fixture, `${source.key}: no recorded fixture`);
    const core = source.strategy === 'inline'
      ? extractMp3s(fixture.listing)
      : extractPostLinks(fixture.listing, source.postLinkFilter, source.baseUrl);
    assert.ok(core.length > 0, `${source.key}: parser found no candidates`);
    if (source.strategy === 'posts') assert.ok(fixture.post, `${source.key}: no post-page fixture`);
  }
});

test('inline fixture: tehranmusic groups variants by identity and keeps the best', () => {
  const urls = extractMp3s(TEHRANMUSIC_LIST);
  assert.equal(urls.length, 3, 'three distinct MP3s, cover image ignored');
  const byKey = new Map<string, string[]>();
  for (const url of urls) byKey.set(songKey(url), [...(byKey.get(songKey(url)) ?? []), url]);
  assert.equal(byKey.size, 2, 'two distinct songs');
  const best = pickBestVariant(byKey.get('artist one - song one')!);
  assert.ok(best?.url.endsWith('%5B320%5D.mp3'));
  assert.equal(best?.bitrate, 320);
  assert.deepEqual(splitArtistTitle('artist one - song one'), { artist: 'artist one', title: 'song one' });
});

test('inline fixture: mifamusic reads parenthesised bitrate tags', () => {
  const best = pickBestVariant(extractMp3s(MIFA_LIST));
  assert.ok(best?.url.includes('(320).mp3'));
  assert.equal(best?.bitrate, 320);
  assert.equal(bitrateOf('https://cdn.mifa-music.ir/Other%20-%20Beta%20(64).mp3'), 64);
});

test('posts fixture: nex1music listing resolves same-origin posts only', () => {
  const source = SOURCES.find((s) => s.key === 'nex1music')!;
  assert.deepEqual(extractPostLinks(NEX1_LIST, source.postLinkFilter, source.baseUrl), [
    'https://nex1music.com/2024/05/song-alpha/',
    'https://nex1music.com/2024/05/song-beta/',
  ]);
});

test('posts fixture: nex1music post page yields a best variant and cover', () => {
  const best = pickBestVariant(extractMp3s(NEX1_POST));
  assert.equal(best?.bitrate, 320);
  assert.equal(ogImage(NEX1_POST), 'https://nex1music.com/wp-content/uploads/cover.jpg');
  assert.deepEqual(splitArtistTitle(songKey(best!.url)), { artist: 'artist three', title: 'song three' });
});

test('posts fixture: irmusic listing keeps numeric posts and drops category pages', () => {
  const source = SOURCES.find((s) => s.key === 'irmusic')!;
  assert.deepEqual(extractPostLinks(IRMUSIC_LIST, source.postLinkFilter, source.baseUrl), [
    'https://ir-music.ir/4821/song-one/',
    'https://ir-music.ir/4822/song-two/',
  ]);
  assert.equal(pickBestVariant(extractMp3s(IRMUSIC_POST))?.bitrate, 320, 'untagged full stream outranks the 128 tag');
});

test('posts fixture: radiojavan song links parse into deterministic streams', () => {
  const source = SOURCES.find((s) => s.key === 'radiojavan')!;
  const links = extractPostLinks(RJ_LIST, source.postLinkFilter, source.baseUrl);
  assert.deepEqual(links, [
    'https://play.radiojavan.com/song/baran-baroon/',
    'https://play.radiojavan.com/song/shab-haye-sard/',
  ]);
  const post = parseRadioJavanPost(RJ_POST, links[0]);
  assert.deepEqual(post, {
    slug: 'baran-baroon',
    title: 'Baran',
    artist: 'Hamid Hami',
    cover: 'https://cdn.rjmedia-content.app/covers/baran.jpg',
  });
  assert.equal(rjStream(post!.slug), 'https://host2.rjmedia-content.app/media/mp3/baran-baroon/mp3_320.mp3');
});
