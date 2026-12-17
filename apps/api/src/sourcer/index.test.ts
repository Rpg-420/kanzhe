import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { CircuitBreakerRegistry } from '@jamiomusic/sourcer';
import { prisma } from '../db';
import { fetchHtml, MAX_HTML_BYTES, type FetchLike } from './fetch-html';
import {
  runSourceWithBreaker,
  runSource,
  runSourceInner,
  persist,
  clampLimit,
  POSTS_STRATEGY_MAX,
  mediaFilename,
  mediaArtistTitle,
  ingestEventForStatus,
  runStatus,
  sourceRunHttpStatus,
  sourceBreakers,
  sourceBreakerBoard,
  resetSourceBreaker,
  registerSourceBreakerRoutes,
  SOURCES,
  type SourceRunOutcome,
  type IngestEvent,
} from './index';

/** Controllable millisecond clock — advance() moves the breaker's notion of time. */
function fakeClock(start = 0) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => { now += ms; },
  };
}

function outcome(status: string, seen = 1, saved = 1): SourceRunOutcome {
  return { seen, saved, ledgerId: `ledger-${status}`, status };
}

/** Minimal Prisma-shaped double; only the delegates the crawler touches. */
function fakeCrawlDb(opts: { failFirstUpsert?: boolean; ownedBySourceId?: boolean } = {}) {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = [];
  const upserts: Array<{ create: { slug: string; sourceId: string } }> = [];
  const trackUpdates: Array<{ where: { id: string }; data: Record<string, unknown> }> = [];
  const db = {
    sourceConfig: { findUnique: async () => ({ enabled: true }) },
    ingestJob: {
      create: async () => ({ id: 'ledger-1' }),
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => { updates.push(args); return args.data; },
      updateMany: async () => ({ count: 0 }),
    },
    artist: { findFirst: async () => ({ id: 'artist-1' }), create: async () => ({ id: 'artist-1' }) },
    track: {
      upsert: async (args: { create: { slug: string; sourceId: string } }) => {
        upserts.push(args);
        if (opts.failFirstUpsert && upserts.length === 1) throw { code: 'P2002' };
        return { id: 'track-1' };
      },
      // The recovery path: a P2002 on `sourceId` means the row already exists
      // under that id, so it must be adopted rather than re-created.
      findUnique: async (args: { where: { sourceId?: string } }) =>
        opts.ownedBySourceId && args.where.sourceId ? { id: 'owned-track' } : null,
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        trackUpdates.push(args);
        return { id: args.where.id };
      },
    },
    trackVariant: { upsert: async () => ({}) },
  } as unknown as typeof prisma;
  return { db, updates, upserts, trackUpdates };
}

const clickOpts = { title: 'One', artist: 'Artist', streamUrl: 'https://cdn.test/a.mp3', source: 'nex1' };

test('a successful run is returned unchanged and keeps the breaker closed', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 2, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  const run = async () => { calls += 1; return outcome('COMPLETED'); };

  const res = await runSourceWithBreaker(registry, run, 'nex1music');

  assert.equal(res.blocked, false);
  assert.equal(res.saved, 1);
  assert.equal(res.ledgerId, 'ledger-COMPLETED');
  assert.equal(calls, 1);
  assert.equal(registry.for('nex1music').state(), 'closed');
});

test('PARTIAL is not a breaker failure', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  await runSourceWithBreaker(registry, async () => outcome('PARTIAL', 5, 2), 'partial');
  assert.equal(registry.for('partial').state(), 'closed');
});

test('consecutive FAILED runs trip the breaker open, then calls are refused honestly', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 2, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  const run = async () => { calls += 1; return outcome('FAILED', 1, 0); };

  await runSourceWithBreaker(registry, run, 'radiojavan');
  assert.equal(registry.for('radiojavan').state(), 'closed'); // 1 < threshold 2
  await runSourceWithBreaker(registry, run, 'radiojavan');
  assert.equal(registry.for('radiojavan').state(), 'open');

  const blocked = await runSourceWithBreaker(registry, run, 'radiojavan');
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.reason, 'circuit-open');
  assert.equal(blocked.status, 'CIRCUIT_OPEN');
  assert.equal(blocked.seen, 0);
  assert.equal(blocked.saved, 0);
  assert.equal(blocked.ledgerId, '');
  if ('reason' in blocked && blocked.reason === 'circuit-open') {
    assert.ok(blocked.retryAfterMs > 0);
  }
  assert.match(blocked.message, /مدار باز/);
  assert.equal(calls, 2, 'the fake run must not be called while open');
});

test('a thrown run error is recorded as a failure and rethrown unchanged', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  const run = async () => { throw new Error('listing page unreachable'); };

  await assert.rejects(() => runSourceWithBreaker(registry, run, 'irmusic'), /listing page unreachable/);
  assert.equal(registry.for('irmusic').state(), 'open');
});

test('after cooldown one half-open probe is admitted and a success closes the breaker', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  let calls = 0;
  await runSourceWithBreaker(registry, async () => { calls += 1; return outcome('FAILED'); }, 'nex1');
  assert.equal(registry.for('nex1').state(), 'open');

  clock.advance(1_000);
  const res = await runSourceWithBreaker(registry, async () => { calls += 1; return outcome('COMPLETED'); }, 'nex1');

  assert.equal(res.blocked, false);
  assert.equal(calls, 2);
  assert.equal(registry.for('nex1').state(), 'closed');
});

test('a failed half-open probe reopens with a fresh cooldown', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  const fail = async () => outcome('FAILED');

  await runSourceWithBreaker(registry, fail, 'rj');
  clock.advance(1_000);
  assert.equal(registry.for('rj').state(), 'half-open');

  await runSourceWithBreaker(registry, fail, 'rj');
  assert.equal(registry.for('rj').state(), 'open');

  clock.advance(500);
  const blocked = await runSourceWithBreaker(registry, fail, 'rj');
  assert.equal(blocked.blocked, true);
  if ('reason' in blocked && blocked.reason === 'circuit-open') {
    assert.ok(blocked.retryAfterMs > 0, 'a failed probe restarts the cooldown');
  }
});

test('only one probe is admitted while a half-open run is in flight', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 1_000, now: clock.now });
  await runSourceWithBreaker(registry, async () => outcome('FAILED'), 'x');
  clock.advance(1_000);

  let release!: (value: SourceRunOutcome) => void;
  const gate = new Promise<SourceRunOutcome>((resolve) => { release = resolve; });
  const first = runSourceWithBreaker(registry, async () => gate, 'x');
  const second = await runSourceWithBreaker(registry, async () => outcome('COMPLETED'), 'x');

  assert.equal(second.blocked, true, 'concurrent caller is refused during the probe');
  release(outcome('COMPLETED'));
  assert.equal((await first).blocked, false);
  assert.equal(registry.for('x').state(), 'closed');
});

test('breakers are independent per key', async () => {
  const clock = fakeClock();
  const registry = new CircuitBreakerRegistry({ failureThreshold: 1, cooldownMs: 10_000, now: clock.now });
  await runSourceWithBreaker(registry, async () => outcome('FAILED'), 'a');
  assert.equal(registry.for('a').state(), 'open');
  assert.equal(registry.for('b').state(), 'closed');
  assert.deepEqual(registry.snapshot(), {
    a: { state: 'open', failures: 1 },
    b: { state: 'closed', failures: 0 },
  });
});

test('the admin board exposes state and reset clears one breaker', async () => {
  const key = `admin-board-${Date.now()}`;
  const breaker = sourceBreakers.for(key);
  breaker.recordFailure();
  breaker.recordFailure();
  breaker.recordFailure(); // module registry threshold is 3

  assert.equal(sourceBreakerBoard()[key].state, 'open');
  assert.equal(resetSourceBreaker(key), true);
  assert.equal(sourceBreakerBoard()[key].state, 'closed');
  assert.equal(sourceBreakerBoard()[key].failures, 0);
  assert.equal(resetSourceBreaker('never-seen-key'), false, 'unknown key is not silently reset');
  sourceBreakers.reset(key); // leave no residue for other tests
});

/* ── bounds & URL hygiene ─────────────────────────────────────────────────── */

test('limit is clamped into 1..50 with a finite fallback', () => {
  assert.equal(clampLimit(0), 1);
  assert.equal(clampLimit(-9), 1);
  assert.equal(clampLimit(999), 50);
  assert.equal(clampLimit(7.9), 7);
  assert.equal(clampLimit(20), 20);
  assert.equal(clampLimit(NaN), 20);
  assert.equal(clampLimit(undefined), 20);
});

test('mediaFilename drops query and fragment before the filename is parsed', () => {
  assert.equal(mediaFilename('https://cdn.test/mp3/Artist%20-%20Song.mp3?token=abc#frag'), 'Artist%20-%20Song.mp3');
  assert.equal(mediaFilename('https://cdn.test/mp3/Song.mp3#x'), 'Song.mp3');
  assert.equal(mediaFilename('/relative/Song.mp3?dl=1'), 'Song.mp3');
});

test('inline fallback keeps display case instead of the lowercased song key', () => {
  assert.deepEqual(
    mediaArtistTitle('https://cdn.test/mp3/My%20Artist%20-%20My%20Song%20(128).mp3?token=abc'),
    { artist: 'My Artist', title: 'My Song' },
  );
  assert.deepEqual(
    mediaArtistTitle('https://cdn.test/mp3/Solo%20Title.mp3'),
    { artist: 'Unknown Artist', title: 'Solo Title' },
  );
});

test('ingest events announce the ledger status, not a blanket success', () => {
  assert.equal(ingestEventForStatus('COMPLETED'), 'ingest.completed');
  assert.equal(ingestEventForStatus('PARTIAL'), 'ingest.partial');
  assert.equal(ingestEventForStatus('FAILED'), 'ingest.failed');
});

test('a blocked already-running run maps to HTTP 409', async () => {
  const { db } = fakeCrawlDb();
  const gateUrl = SOURCES.find((s) => s.key === 'nex1music')!.listUrl;
  let release!: (value: string | null) => void;
  const gate = new Promise<string | null>((resolve) => { release = resolve; });
  const deps = {
    db,
    getHtml: async (url: string) => (url === gateUrl ? gate : '<html></html>'),
    probe: async () => false,
    sleep: async () => {},
    now: () => 1_000_000,
    fulfil: async () => {},
    dispatch: async (_event: IngestEvent, _data: Record<string, unknown>) => {},
  };

  const first = runSource('nex1music', 5, deps);
  await new Promise((resolve) => setImmediate(resolve)); // let the gate close
  const second = await runSource('nex1music', 5, deps);

  assert.equal(second.blocked, true);
  if (second.blocked) {
    assert.equal(second.reason, 'already-running');
    assert.equal(second.status, 'ALREADY_RUNNING');
    assert.equal(sourceRunHttpStatus(second), 409);
  }
  release('<html></html>');
  await first;
});

/* ── persist probe gate / slug fallback ───────────────────────────────────── */

test('persist gates on the probe and touches no store when the stream is unplayable', async () => {
  let probed = '';
  const db = {
    artist: { findFirst: async () => { throw new Error('store must not be touched'); } },
  } as unknown as typeof prisma;
  const saved = await persist(clickOpts, {
    probe: async (url) => { probed = url; return false; },
    db,
  });
  assert.equal(saved, false);
  assert.equal(probed, clickOpts.streamUrl);
});

test('persist falls back to a suffixed slug on a P2002 collision', async () => {
  const { upserts, db } = fakeCrawlDb({ failFirstUpsert: true });
  const saved = await persist(clickOpts, { probe: async () => true, db });
  assert.equal(saved, true);
  assert.equal(upserts.length, 2);
  const first = upserts[0]!.create.slug;
  const second = upserts[1]!.create.slug;
  assert.ok(second.startsWith(`${first}-`), `${second} should extend ${first}`);
  assert.equal(upserts[1]!.create.sourceId, `src-nex1-${second}`);
});

/* ── PARTIAL & failed counting, limit clamping in a real crawl ───────────── */

test('a skipped post increments failed, yields PARTIAL and emits ingest.partial', async () => {
  const { db, updates } = fakeCrawlDb();
  const listUrl = 'https://nex1music.com/';
  const listing = '<a href="https://nex1music.com/one/">one</a><a href="https://nex1music.com/two/">two</a>';
  const withMp3 = '<a href="https://cdn.test/Artist%20-%20One.mp3?token=xyz">dl</a>';
  const withoutMp3 = '<html><body>nothing to parse</body></html>';
  const sent: Array<{ event: IngestEvent; data: Record<string, unknown> }> = [];

  const res = await runSourceInner('nex1music', 20, {
    db,
    getHtml: async (url) => (url === listUrl ? listing : url.endsWith('/one/') ? withMp3 : withoutMp3),
    probe: async () => true,
    sleep: async () => {},
    now: () => 1_000_000,
    fulfil: async () => {},
    dispatch: async (event, data) => { sent.push({ event, data }); },
  });

  assert.deepEqual({ seen: res.seen, saved: res.saved, status: res.status }, { seen: 2, saved: 1, status: 'PARTIAL' });
  assert.equal(updates[0]!.data.status, 'PARTIAL');
  assert.equal(updates[0]!.data.itemsCount, 1);
  assert.match(String(updates[0]!.data.message), /1 خطا/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.event, 'ingest.partial');
  assert.equal(sent[0]!.data.failed, 1);
});

test('a posts crawl is capped by strategy, not by the global limit', async () => {
  // Each item of a 'posts' source costs its own page fetch, so the global
  // MAX_LIMIT (50) made these runs die on their deadline and save nothing. The
  // strategy cap keeps the crawl inside its budget.
  const { db } = fakeCrawlDb();
  const listUrl = 'https://nex1music.com/';
  const listing = Array.from({ length: 60 }, (_, i) => `<a href="https://nex1music.com/p${i}/">x</a>`).join('');
  let fetches = 0;
  const res = await runSourceInner('nex1music', 999, {
    db,
    getHtml: async (url) => { fetches += 1; return url === listUrl ? listing : '<html></html>'; },
    probe: async () => false,
    sleep: async () => {},
    now: () => 1_000_000,
    fulfil: async () => {},
    dispatch: async () => {},
  });
  assert.equal(res.seen, POSTS_STRATEGY_MAX, 'posts strategy caps the run');
  assert.equal(fetches, POSTS_STRATEGY_MAX + 1, 'one listing fetch plus the capped post fetches');
});

/* ── bounded HTML fetch ───────────────────────────────────────────────────── */

function streamedHtml(
  text: string,
  contentType: string | null = 'text/html; charset=utf-8',
  declaredLength?: string,
): Response {
  const bytes = new TextEncoder().encode(text);
  return {
    status: 200,
    ok: true,
    headers: {
      get: (k: string) =>
        k === 'content-type' ? contentType : k === 'content-length' ? declaredLength ?? String(bytes.length) : null,
    },
    body: new ReadableStream<Uint8Array>({ start: (c) => { c.enqueue(bytes); c.close(); } }),
    text: async () => text,
  } as unknown as Response;
}

test('fetchHtml streams HTML within budget but refuses other media types', async () => {
  const f: FetchLike = async () => streamedHtml('<html>ok</html>');
  assert.equal(await fetchHtml('https://pub.test/page', f), '<html>ok</html>');

  const json: FetchLike = async () => streamedHtml('{"not":"html"}', 'application/json');
  assert.equal(await fetchHtml('https://pub.test/api', json), null);
});

test('fetchHtml refuses an oversized body by declared length and by streamed bytes', async () => {
  const lying = new Uint8Array(MAX_HTML_BYTES + 1);
  const headerOnly: FetchLike = async () =>
    streamedHtml('tiny', 'text/html', String(MAX_HTML_BYTES + 1));
  assert.equal(await fetchHtml('https://pub.test/huge-header', headerOnly), null);

  // Content-Length is absent/understated; the streaming budget must still hold.
  let read = false;
  const streamed: FetchLike = async () => ({
    status: 200,
    ok: true,
    headers: { get: (k: string) => (k === 'content-type' ? 'text/html' : k === 'content-length' ? '1' : null) },
    body: new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(lying.subarray(0, MAX_HTML_BYTES)); c.enqueue(lying.subarray(MAX_HTML_BYTES)); c.close(); },
      pull() { read = true; },
    }),
    text: async () => { read = true; return ''; },
  } as unknown as Response);
  assert.equal(await fetchHtml('https://pub.test/liar', streamed), null);
  assert.equal(read, false, 'the body reader must be cancelled before the whole page is consumed');
});

/* ── breaker reset route: viewer denied, editor allowed + audited ────────── */

test('breaker reset is 403 for a viewer and 200 (audited) for an editor', async () => {
  const key = `reset-route-${Date.now()}`;
  // The module registry trips at three consecutive failures.
  for (let i = 0; i < 3; i += 1) sourceBreakers.for(key).recordFailure();
  assert.equal(sourceBreakerBoard()[key].state, 'open');

  const audited: string[] = [];
  const app = Fastify();
  await registerSourceBreakerRoutes(app, {
    permit: async (req) => (req.headers['x-role'] === 'editor' ? { id: 'editor-1' } : null),
    audit: async (_req, action) => { audited.push(action); },
  });
  await app.ready();
  try {
    const viewer = await app.inject({ method: 'POST', url: `/api/v1/admin/sources/breakers/${key}/reset` });
    assert.equal(viewer.statusCode, 403, viewer.body);
    assert.equal(sourceBreakerBoard()[key].state, 'open', 'a denied viewer must not reset anything');

    const editor = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/sources/breakers/${key}/reset`,
      headers: { 'x-role': 'editor' },
    });
    assert.equal(editor.statusCode, 200, editor.body);
    assert.deepEqual(editor.json(), { ok: true, key });
    assert.equal(sourceBreakerBoard()[key].state, 'closed');
    assert.deepEqual(audited, ['source.breaker.reset']);
  } finally {
    await app.close();
    sourceBreakers.reset(key);
  }
});

test('a P2002 on sourceId adopts the row that owns it instead of re-creating it', async () => {
  // Re-importing the same upstream item after a spelling change hit `sourceId`
  // twice: once on the identity upsert and again on the slug retry, so a track we
  // already had was reported as a failure.
  const { upserts, trackUpdates, db } = fakeCrawlDb({ failFirstUpsert: true, ownedBySourceId: true });
  const saved = await persist(
    { ...clickOpts, sourceId: 'rj-some-song' },
    { probe: async () => true, db },
  );
  assert.equal(saved, true);
  assert.equal(upserts.length, 1, 'no second create attempt');
  assert.equal(trackUpdates.length, 1);
  assert.equal(trackUpdates[0]!.where.id, 'owned-track');
});

test('a crawl that saw nothing is not reported as a success', () => {
  // `seen === 0` used to fall through to COMPLETED, so a source whose selectors
  // broke — or that was simply unreachable — looked like a clean empty run and
  // never reached the breaker.
  assert.equal(runStatus(0, 0, 0), 'PARTIAL');
  assert.equal(runStatus(0, 0, 0, true), 'FAILED');
  assert.equal(runStatus(0, 0, 3), 'FAILED');
});

test('a full crawl is COMPLETED and a lossy one is PARTIAL', () => {
  assert.equal(runStatus(10, 10, 0), 'COMPLETED');
  assert.equal(runStatus(10, 8, 0), 'PARTIAL');
  assert.equal(runStatus(10, 10, 1), 'PARTIAL');
  assert.equal(runStatus(10, 10, 0, true), 'PARTIAL');
  // Once a source has hard-failed it stays FAILED until an operator resets it.
  assert.equal(runStatus(10, 10, 0, false, 'FAILED'), 'FAILED');
});

test('persist normalises the artist before the artist lookup/create', async () => {
  const lookups: Array<Record<string, unknown>> = [];
  const upserts: Array<Record<string, unknown>> = [];
  const db = {
    artist: {
      findFirst: async (args: { where: Record<string, unknown> }) => {
        lookups.push(args.where);
        return { id: 'artist-1' };
      },
      create: async () => { throw new Error('must not create when the normalised artist exists'); },
    },
    track: {
      findFirst: async () => null,
      upsert: async (args: Record<string, unknown>) => { upserts.push(args); return { id: 'track-1' }; },
    },
    trackVariant: { upsert: async () => ({}) },
  } as unknown as typeof prisma;

  const saved = await persist(
    { ...clickOpts, title: '  Song  ', artist: '  Artist\u00A0Name  ' },
    { probe: async () => true, db },
  );
  assert.equal(saved, true);
  assert.deepEqual(lookups[0]?.name, { equals: 'Artist Name', mode: 'insensitive' });
  assert.equal((upserts[0]?.create as { artistName?: string })?.artistName, 'Artist Name');
});
