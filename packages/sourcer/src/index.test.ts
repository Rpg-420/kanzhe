import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCES,
  rjStream,
  isValidSlug,
  stripQuality,
  songKey,
  bitrateOf,
  splitArtistTitle,
  extractMp3s,
  extractInlineTracks,
  extractPostLinks,
  guessFormat,
  pickBestVariant,
  decodeEntities,
  extractRadioJavanEpisodeSlugs,
  parseRadioJavanEpisode,
  parseRadioJavanPost,
  parseRadioJavanShow,
  rjPodcastStream,
  parseJioSaavnItem,
  parseDeezerItem,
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
  // Version words are identity, not quality: a live take must not collapse onto
  // the studio recording's songKey.
  assert.equal(stripQuality('Song (Live) [320]'), 'Song (Live)');
  assert.equal(stripQuality('Song (Remix) (2020)'), 'Song (Remix)');
  assert.notEqual(songKey('https://x/a/S-%20Song%20(Live).mp3'), songKey('https://x/a/S-%20Song.mp3'));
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

const SAHAND_LIST = `
<html><body>
  <div class="posts-bod">
    <h2><a href="https://sahand-music.ir/1405/09/arown-a-vaghti-rafti/">دانلود آهنگ از وقتی رفتی</a></h2>
    <audio preload="none" src="https://xx.sahand-music.ir/Arch/A/Arown/1405/Arown%20-%20A%20Vaghti%20Rafti.mp3"></audio>
    <a href="https://xx.sahand-music.ir/Archive/D/Dekamond/1405/Dekamond%20Ft%20Xaniar%20-%20Bi%20Khodafezi.mp3">دانلود</a>
    <img src="https://sahand-music.ir/photos/2026/11/111118.webp"/>
  </div>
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
  sahandmusic: { listing: SAHAND_LIST },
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

/* ── audit regressions: URL / parsing helpers ───────────────────────────── */

test('bitrateOf scans only the filename, never the host or query string', () => {
  assert.equal(bitrateOf('https://128.example.com/song.mp3'), 320);
  assert.equal(bitrateOf('https://cdn.example.com/song.mp3?bitrate=128'), 320);
  assert.equal(bitrateOf('https://cdn.example.com/song-128.mp3?x=64'), 128);
  assert.equal(bitrateOf('https://64.example.com/song%20(64).mp3'), 64);
});

test('extractMp3s does not jump across an embedded http in a query string', () => {
  const html = `<a href="https://a.example/page?next=http://b.example/song.mp3">x</a>`;
  assert.deepEqual(extractMp3s(html), ['http://b.example/song.mp3']);
  assert.deepEqual(extractMp3s('https://a.example/x.mp3?next=http://b.example/y.mp3'), [
    'https://a.example/x.mp3?next=http://b.example/y.mp3',
  ]);
});

test('extractPostLinks tolerates a global filter regex without skipping links', () => {
  const html = `
    <a href="/song/a/">a</a>
    <a href="/song/b/">b</a>
    <a href="/song/c/">c</a>`;
  const filter = /\/song\//g; // a naive test() would skip every other link
  assert.deepEqual(extractPostLinks(html, filter, 'https://site.example'), [
    'https://site.example/song/a/',
    'https://site.example/song/b/',
    'https://site.example/song/c/',
  ]);
  assert.equal(filter.lastIndex, 0, 'the caller-supplied regex is not mutated');
});

test('extractPostLinks reads single-quoted, unquoted and uppercase hrefs', () => {
  const html = `
    <a href='/song/a/'>a</a>
    <a href=/song/b/>b</a>
    <A HREF = "/song/c/">c</A>`;
  assert.deepEqual(extractPostLinks(html, /\/song\//, 'https://site.example'), [
    'https://site.example/song/a/',
    'https://site.example/song/b/',
    'https://site.example/song/c/',
  ]);
});

test('guessFormat strips a hash suffix as well as a query string', () => {
  assert.equal(guessFormat('https://x/a.m4a#t=10'), 'm4a');
  assert.equal(guessFormat('https://x/a.mp3#t=10'), 'mp3');
  assert.equal(guessFormat('https://x/a.mp3?q=1#t=2'), 'mp3');
});

test('parseRadioJavanPost splits on the last "by" when the title contains one', () => {
  const html = `<meta property="og:title" content="Song by Band by Producer" />`;
  const post = parseRadioJavanPost(html, 'https://play.radiojavan.com/song/x');
  assert.equal(post?.title, 'Song by Band');
  assert.equal(post?.artist, 'Producer');

  const withSuffix = `<meta property="og:title" content="Stand By Me - Single by The Artist" />`;
  const post2 = parseRadioJavanPost(withSuffix, 'https://play.radiojavan.com/song/y');
  assert.equal(post2?.title, 'Stand By Me');
  assert.equal(post2?.artist, 'The Artist');
});

test('parseRadioJavanPost accepts uppercase and underscored slugs', () => {
  const html = `<meta property="og:title" content="T by A" />`;
  const post = parseRadioJavanPost(html, 'https://play.radiojavan.com/song/Baran_Baroon/');
  assert.equal(post?.slug, 'Baran_Baroon');
  assert.equal(
    rjStream(post!.slug),
    'https://host2.rjmedia-content.app/media/mp3/Baran_Baroon/mp3_320.mp3',
  );
});

test('rjStream rejects slugs that are not a single safe path segment', () => {
  assert.throws(() => rjStream('../../evil'), TypeError);
  assert.throws(() => rjStream(''), TypeError);
  assert.throws(() => rjStream('bad slug'), TypeError);
  assert.equal(isValidSlug('abc-123_XYZ'), true);
  assert.equal(isValidSlug('../evil'), false);
});

/* ── audit regressions: circuit breaker ─────────────────────────────────── */

test('concurrent execute calls in half-open admit only one probe', async () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 100, now: clock.now });
  cb.recordFailure();
  clock.advance(100);
  assert.equal(cb.state(), 'half-open');

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started = 0;
  const first = cb.execute(async () => { started += 1; await gate; return 'first'; });
  await assert.rejects(
    cb.execute(() => { started += 1; return 'second'; }),
    CircuitOpenError,
  );
  assert.equal(started, 1, 'the concurrent caller never ran');
  release();
  assert.equal(await first, 'first');
  assert.equal(cb.state(), 'closed');
});

test('a hung half-open probe releases its slot after probeTimeoutMs', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({
    failureThreshold: 1, cooldownMs: 500, probeTimeoutMs: 300, now: clock.now,
  });
  cb.recordFailure();                       // open at t=1000
  clock.advance(500);                       // t=1500 -> half-open
  assert.equal(cb.tryAcquire(), true, 'probe acquired');
  assert.equal(cb.tryAcquire(), false, 'only one probe');
  assert.equal(cb.retryAfterMs(), 300, 'remaining probe timeout');

  clock.advance(299);                       // t=1799
  assert.equal(cb.state(), 'half-open');
  assert.equal(cb.tryAcquire(), false);
  assert.equal(cb.retryAfterMs(), 1);

  clock.advance(1);                         // t=1800 -> probe deadline
  assert.equal(cb.state(), 'open', 'auto-reopened on probe timeout');
  assert.equal(cb.tryAcquire(), false);
  assert.equal(cb.retryAfterMs(), 500, 'fresh cooldown after the timeout');

  clock.advance(499);
  assert.equal(cb.tryAcquire(), false);
  clock.advance(1);
  assert.equal(cb.state(), 'half-open');
  assert.equal(cb.tryAcquire(), true, 'a fresh probe can now run');
});

test('retryAfterMs counts down through the OPEN cooldown', () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  cb.recordFailure();
  assert.equal(cb.retryAfterMs(), 1_000);
  clock.advance(250);
  assert.equal(cb.retryAfterMs(), 750);
  clock.advance(749);
  assert.equal(cb.retryAfterMs(), 1);
  clock.advance(1);
  assert.equal(cb.retryAfterMs(), 0, 'probe is due');
  assert.equal(cb.state(), 'half-open');
});

test('a stale cross-generation outcome cannot close a later probe', async () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({
    failureThreshold: 1, cooldownMs: 100, probeTimeoutMs: 50, now: clock.now,
  });
  cb.recordFailure();
  clock.advance(100);

  let finishOld!: (v: string) => void;
  const oldGate = new Promise<string>((resolve) => { finishOld = resolve; });
  const old = cb.execute(() => oldGate);   // probe generation A (deadline 1150)

  clock.advance(50);
  assert.equal(cb.state(), 'open', 'the hung probe timed out');
  clock.advance(100);                       // fresh cooldown elapsed

  let finishFresh!: (v: string) => void;
  const freshGate = new Promise<string>((resolve) => { finishFresh = resolve; });
  const fresh = cb.execute(() => freshGate); // probe generation B
  assert.equal(cb.tryAcquire(), false, 'generation B owns the single probe slot');

  finishOld('stale');
  assert.equal(await old, 'stale');
  assert.equal(cb.state(), 'half-open', 'a stale success did not close the circuit');
  assert.equal(cb.tryAcquire(), false, 'generation B still owns the slot');

  finishFresh('fresh');
  assert.equal(await fresh, 'fresh');
  assert.equal(cb.state(), 'closed', 'the current generation succeeds');
});

test('an outcome arriving after reset is ignored', async () => {
  const clock = fakeClock();
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  let fail!: () => void;
  const gate = new Promise<void>((_resolve, reject) => { fail = () => reject(new Error('late')); });
  const settled = cb.execute(() => gate).catch(() => 'failed');
  cb.reset();
  fail();
  await settled;
  assert.equal(cb.state(), 'closed');
  assert.equal(cb.failureCount, 0, 'the stale failure was ignored');
});

test('parseJioSaavnItem extracts 320kbps stream, high-res artwork and metadata', () => {
  const item = {
    id: 's-12345',
    name: 'Gole Yakh',
    primaryArtists: 'Kourosh Yaghmaei',
    album: { name: 'Back From The Brink' },
    duration: 215,
    image: [
      { quality: '50x50', url: 'https://cdn.test/50.jpg' },
      { quality: '500x500', url: 'https://cdn.test/500.jpg' },
    ],
    downloadUrl: [
      { quality: '160kbps', url: 'https://cdn.test/160.mp4' },
      { quality: '320kbps', url: 'https://cdn.test/320.mp4' },
    ],
  };

  const parsed = parseJioSaavnItem(item);
  assert.ok(parsed);
  assert.equal(parsed.id, 's-12345');
  assert.equal(parsed.title, 'Gole Yakh');
  assert.equal(parsed.artist, 'Kourosh Yaghmaei');
  assert.equal(parsed.album, 'Back From The Brink');
  assert.equal(parsed.duration, 215);
  assert.equal(parsed.streamUrl, 'https://cdn.test/320.mp4');
  assert.equal(parsed.coverUrl, 'https://cdn.test/500.jpg');
  assert.equal(parsed.bitrate, 320);
  assert.equal(parsed.source, 'jiosaavn');

  assert.equal(parseJioSaavnItem(null), null);
  assert.equal(parseJioSaavnItem({ id: '1' }), null); // no stream or title
});

test('parseDeezerItem parses title, artist, album and 30s preview stream', () => {
  const item = {
    id: 998877,
    title: 'Instant Crush',
    artist: { name: 'Daft Punk' },
    album: { title: 'Random Access Memories', cover_xl: 'https://e-cdns-images.dzcdn.net/xl.jpg' },
    duration: 337,
    preview: 'https://cdns-preview-d.dzcdn.net/stream.mp3',
  };

  const parsed = parseDeezerItem(item);
  assert.ok(parsed);
  if (!parsed) return;
  assert.equal(parsed.id, '998877');
  assert.equal(parsed.title, 'Instant Crush');
  assert.equal(parsed.artist, 'Daft Punk');
  assert.equal(parsed.album, 'Random Access Memories');
  // The stream is Deezer's 30-second preview, so duration is clamped to 30.
  assert.equal(parsed.duration, 30);
  assert.equal(parsed.streamUrl, 'https://cdns-preview-d.dzcdn.net/stream.mp3');
  assert.equal(parsed.coverUrl, 'https://e-cdns-images.dzcdn.net/xl.jpg');
  assert.equal(parsed.source, 'deezer');

  assert.equal(parseDeezerItem(null), null);
  // No preview URL means the row cannot play: return null instead of streamUrl ''.
  assert.equal(parseDeezerItem({ ...item, preview: undefined }), null);
});

test('extractInlineTracks reads data-image/data-artist/data-track and nearby img fallbacks', () => {
  const html = `
    <div class="grid-item">
      <div class="mcpplay"
           data-artist="کوروش بیژنی"
           data-track="عشق خاص"
           data-image="https://mytehranmusic.com/wp-content/uploads/2026/11/cover.jpg"
           data-music="https://dl.mytehranmusic.com/music/Koorosh%20-%20Eshgh%20(128).mp3">
        <img src="https://mytehranmusic.com/theme/image/playic.svg" />
      </div>
    </div>
    <article>
      <img src="https://nex1music.com/wp-content/uploads/2026/11/artwork.jpg" />
      <img src="https://nex1music.com/assets/img/favicon-logo.png" />
      <a href="https://dl.nex1music.com/Siavash%20-%20Ashegh%20(320).mp3">320</a>
    </article>`;
  const items = extractInlineTracks(html);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    url: 'https://dl.mytehranmusic.com/music/Koorosh%20-%20Eshgh%20(128).mp3',
    coverUrl: 'https://mytehranmusic.com/wp-content/uploads/2026/11/cover.jpg',
    artist: 'کوروش بیژنی',
    title: 'عشق خاص',
  });
  assert.deepEqual(items[1], {
    url: 'https://dl.nex1music.com/Siavash%20-%20Ashegh%20(320).mp3',
    coverUrl: 'https://nex1music.com/wp-content/uploads/2026/11/artwork.jpg',
  });
});

test('extractPostLinks extracts RSS <link> entries alongside hrefs', () => {
  const rss = `
    <rss><channel>
      <item><link>https://mifa-music.ir/song-one/</link></item>
      <item><link>https://evil.example/phish/</link></item>
    </channel></rss>`;
  const links = extractPostLinks(rss, /mifa-music\.ir\/(?!feed)[^/]+\/$/, 'https://mifa-music.ir');
  assert.deepEqual(links, ['https://mifa-music.ir/song-one/']);
});

test('an HTML entity in an OpenGraph title does not reach the artist field', () => {
  // Radio Javan serves "Navan &amp; Leila Milki"; storing the literal entity put a
  // "&amp;" in the catalogue and in every artist URL built from it.
  const html = `<meta property="og:title" content="Cetait Lamour by Navan &amp; Leila Milki"/>
                <meta property="og:image" content="https://assets.rjassets.com/static/mp3/x/y.jpg"/>`;
  const post = parseRadioJavanPost(html, 'https://play.radiojavan.com/song/cetait-lamour');
  assert.equal(post?.artist, 'Navan & Leila Milki');
  assert.equal(decodeEntities('Rock &amp; Roll &#39;n&#39; Roll'), "Rock & Roll 'n' Roll");
  assert.equal(decodeEntities('&lt;live&gt;'), '<live>');
});

test('a show page yields episode slugs but not player quality tokens', () => {
  const html = `
    <a href="/podcast/time-lapse-21">ep</a><a href="/podcast/time-lapse-20">ep</a>
    <a href="/podcast/show/time-lapse">show</a>
    <script>{"urls":["/podcast/mp3-192","/podcast/aac-128","/podcast/preview","/podcast/podcast-hls"]}</script>`;
  assert.deepEqual(extractRadioJavanEpisodeSlugs(html), ['time-lapse-21', 'time-lapse-20']);
});

test('show and episode pages expose their own artwork and titles', () => {
  const showHtml = `<meta property="og:title" content="Time Lapse Podcasts on Radio Javan"/>
                    <meta property="og:image" content="https://assets.rjassets.com/static/artists/600/time-lapse-637e2505a4a953d.jpg"/>`;
  const show = parseRadioJavanShow(showHtml, 'https://play.radiojavan.com/podcast/show/time-lapse');
  assert.equal(show?.title, 'Time Lapse');
  assert.equal(show?.cover, 'https://assets.rjassets.com/static/artists/600/time-lapse-637e2505a4a953d.jpg');

  const epHtml = `<meta property="og:title" content="Time Lapse 21 - Podcast by DJ Taahaa"/>
                  <meta property="og:image" content="https://assets.rjassets.com/static/podcasts/time-lapse-21/x.jpg"/>`;
  const ep = parseRadioJavanEpisode(epHtml, 'https://play.radiojavan.com/podcast/time-lapse-21');
  assert.equal(ep?.title, 'Time Lapse 21');
  assert.equal(ep?.host, 'DJ Taahaa');
  assert.equal(rjPodcastStream('time-lapse-21'), 'https://host2.rjmedia-content.app/media/podcast/time-lapse-21/mp3_320.mp3');
  assert.equal(parseRadioJavanEpisode(epHtml, 'https://play.radiojavan.com/podcast/show/time-lapse'), null);
});

test('an artist link carrying &amp; and plus signs becomes a real name', () => {
  // The page links /artist/ali+pishtaz+&amp;+samir and has no "by" in og:title.
  const html = `<meta property="og:title" content="Some Song"/>
                <a href="https://play.radiojavan.com/artist/ali+pishtaz+&amp;+samir">artist</a>
                <meta property="og:image" content="https://assets.rjassets.com/a.jpg"/>`;
  const post = parseRadioJavanPost(html, 'https://play.radiojavan.com/song/some-song');
  assert.equal(post?.artist, 'ali pishtaz & samir');
});


test('signed/flee URL fixtures: query tokens are preserved, markup is not', () => {
  const html = `
    <a href="https://cdn.example/a%20b.mp3?token=abc&sig=128&expires=999">ok</a>
    <script>var u = "https://cdn.example/c.mp3?sig=x\u0026exp=1"; var bad="</script>`;
  assert.deepEqual(extractMp3s(html), [
    'https://cdn.example/a%20b.mp3?token=abc&sig=128&expires=999',
    'https://cdn.example/c.mp3?sig=x&exp=1',
  ]);
  // A signature query must not change track identity or quality detection.
  assert.equal(songKey('https://cdn.example/a%20b.mp3?token=abc&sig=128'), 'a b');
  assert.equal(bitrateOf('https://cdn.example/a.mp3?sig=128'), 320);
});

test('stream slug parser rejects traversal, separators and encoded slashes', () => {
  for (const bad of ['../evil', 'a/b', 'a b', '', '-lead', 'trail-', 'a%2Fb']) {
    assert.equal(isValidSlug(bad), false, bad);
    assert.throws(() => rjStream(bad), TypeError, bad);
  }
  assert.equal(isValidSlug('Band-Name_Song-01'), true);
});
