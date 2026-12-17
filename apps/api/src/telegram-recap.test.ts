import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyRecap,
  formatRecapMessage,
  monthWindow,
  yearMonthKey,
  type RecapEvent,
  type RecapTrackLookup,
} from './telegram-recap';

const tracks: RecapTrackLookup = {
  t1: { title: 'آهنگ یک', artistName: 'خواننده الف', durationSeconds: 200 },
  t2: { title: 'آهنگ دو', artistName: 'خواننده ب', durationSeconds: 180 },
  t3: { title: 'آهنگ سه', artistName: 'خواننده الف', durationSeconds: 100 },
  t4: { title: 'آهنگ چهار', artistName: 'خواننده ج', durationSeconds: 300 },
};

const event = (trackId: string, playedAt: string, extra: Partial<RecapEvent> = {}): RecapEvent => ({
  trackId,
  playedAt,
  ...extra,
});

// ── yearMonthKey (pure) ───────────────────────────────────────────────────
test('yearMonthKey pads the month and follows the Tehran calendar, not UTC', () => {
  assert.equal(yearMonthKey(new Date('2026-01-15T23:30:00Z')), '2026-01');
  assert.equal(yearMonthKey(new Date('2026-11-02T00:10:00Z')), '2026-11');
  // 20:29:59Z is 23:59:59 in Tehran on Nov 30; 20:30Z is local midnight Dec 1.
  assert.equal(yearMonthKey('2026-11-30T20:29:59Z'), '2026-11');
  assert.equal(yearMonthKey('2026-11-30T20:30:00Z'), '2026-12');
  assert.equal(yearMonthKey(Date.UTC(2025, 6, 1)), '2025-07');
});

test('monthWindow starts at local midnight in Asia/Tehran and matches yearMonthKey', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Tehran';
    const justPastLocalMidnight = new Date(2026, 8, 1, 0, 30); // 00:30 local Sept 1
    assert.equal(justPastLocalMidnight.toISOString(), '2026-08-31T21:00:00.000Z');
    const win = monthWindow('2026-09')!;
    assert.equal(win.month, '2026-09');
    assert.equal(win.start.toISOString(), '2026-08-31T20:30:00.000Z');
    assert.equal(win.end.toISOString(), '2026-09-30T20:30:00.000Z');
    assert.equal(yearMonthKey(justPastLocalMidnight), '2026-09');
    const recap = buildMonthlyRecap(
      [event('t1', justPastLocalMidnight.toISOString())],
      { monthKey: '2026-09', month: justPastLocalMidnight },
    );
    assert.equal(recap?.key, '2026-09');
    assert.equal(recap?.totalPlays, 1);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('yearMonthKey is stable for the same instant regardless of input form', () => {
  const d = new Date('2026-09-09T12:00:00Z');
  assert.equal(yearMonthKey(d), yearMonthKey(d.toISOString()));
  assert.equal(yearMonthKey(d), yearMonthKey(d.getTime()));
});

// ── builder (pure) ────────────────────────────────────────────────────────
test('buildMonthlyRecap returns null when the month has no plays', () => {
  const events = [event('t1', '2026-10-05T10:00:00Z')];
  assert.equal(buildMonthlyRecap(events, { month: '2026-11-01T00:00:00Z', tracks }), null);
  assert.equal(buildMonthlyRecap([], { month: '2026-11-01T00:00:00Z', tracks }), null);
});

test('buildMonthlyRecap counts plays, distinct tracks/artists and listening time for the month', () => {
  const events = [
    event('t1', '2026-11-01T10:00:00Z'), // artist الف, 200s
    event('t1', '2026-11-02T10:00:00Z'), // repeat play
    event('t2', '2026-11-03T10:00:00Z'), // artist ب, 180s
    event('t3', '2026-11-04T10:00:00Z'), // artist الف, 100s
    event('t1', '2026-12-01T10:00:00Z'), // different month — ignored
  ];
  const recap = buildMonthlyRecap(events, { month: '2026-11-15T00:00:00Z', tracks });
  assert.ok(recap);
  assert.equal(recap.key, '2026-11');
  assert.equal(recap.year, 2026);
  assert.equal(recap.month, 11);
  assert.equal(recap.totalPlays, 4);
  assert.equal(recap.distinctTracks, 3);
  assert.equal(recap.distinctArtists, 2);
  // 200 + 200 + 180 + 100 = 680 seconds of listening.
  assert.equal(recap.listeningSeconds, 680);
});

test('buildMonthlyRecap ranks top tracks by plays with a deterministic title tie-break', () => {
  const events = [
    event('t1', '2026-11-01T10:00:00Z'),
    event('t1', '2026-11-02T10:00:00Z'),
    event('t1', '2026-11-03T10:00:00Z'),
    event('t2', '2026-11-04T10:00:00Z'),
    event('t2', '2026-11-05T10:00:00Z'),
    event('t3', '2026-11-06T10:00:00Z'),
    event('t4', '2026-11-07T10:00:00Z'),
  ];
  const recap = buildMonthlyRecap(events, { month: '2026-11', tracks, limit: 3 })!;
  assert.deepEqual(recap.topTracks.map((t) => t.trackId), ['t1', 't2', 't3']);
  assert.equal(recap.topTracks[0].title, 'آهنگ یک');
  assert.equal(recap.topTracks[0].artistName, 'خواننده الف');
  assert.equal(recap.topTracks[0].plays, 3);
  // t3 and t4 tie at one play; the explicit limit keeps the list short.
  assert.equal(recap.topTracks.length, 3);
});

test('buildMonthlyRecap ranks top artists by plays and counts their distinct tracks', () => {
  const events = [
    event('t1', '2026-11-01T10:00:00Z'), // الف
    event('t3', '2026-11-02T10:00:00Z'), // الف
    event('t3', '2026-11-03T10:00:00Z'), // الف (3 plays, 2 tracks)
    event('t2', '2026-11-04T10:00:00Z'), // ب (1 play, 1 track)
  ];
  const recap = buildMonthlyRecap(events, { month: '2026-11', tracks })!;
  assert.deepEqual(recap.topArtists, [
    { artistName: 'خواننده الف', plays: 3, tracks: 2 },
    { artistName: 'خواننده ب', plays: 1, tracks: 1 },
  ]);
});

test('buildMonthlyRecap prefers denormalized event fields over the lookup', () => {
  const events = [
    event('t9', '2026-11-01T10:00:00Z', {
      title: 'آهنگ تازه',
      artistName: 'خواننده تازه',
      durationSeconds: 42,
    }),
  ];
  const recap = buildMonthlyRecap(events, { month: '2026-11', tracks })!;
  assert.equal(recap.topTracks[0].title, 'آهنگ تازه');
  assert.equal(recap.topTracks[0].artistName, 'خواننده تازه');
  assert.equal(recap.listeningSeconds, 42);
  assert.equal(recap.topArtists[0].artistName, 'خواننده تازه');
});

test('buildMonthlyRecap falls back to the track id when no metadata exists', () => {
  const events = [event('orphan', '2026-11-01T10:00:00Z')];
  const recap = buildMonthlyRecap(events, { month: '2026-11', tracks })!;
  assert.equal(recap.topTracks[0].title, 'orphan');
  assert.equal(recap.topTracks[0].artistName, '');
  assert.equal(recap.distinctArtists, 0);
  assert.deepEqual(recap.topArtists, []);
  assert.equal(recap.listeningSeconds, 0);
});

test('buildMonthlyRecap ignores malformed rows and clamps a non-positive limit', () => {
  const events = [
    event('t1', 'not-a-date'),
    event('', '2026-11-01T10:00:00Z'),
    event('t2', '2026-11-02T10:00:00Z'),
  ];
  const recap = buildMonthlyRecap(events, { month: '2026-11', tracks, limit: 0 })!;
  assert.equal(recap.totalPlays, 1);
  assert.deepEqual(recap.topTracks, []);
  assert.equal(recap.distinctTracks, 1);
});

test('buildMonthlyRecap defaults to the current month when none is given', () => {
  const now = new Date();
  const events = [event('t1', now.toISOString())];
  const recap = buildMonthlyRecap(events, { tracks });
  assert.ok(recap);
  assert.equal(recap.key, yearMonthKey(now));
  assert.equal(recap.totalPlays, 1);
});

// ── formatter ─────────────────────────────────────────────────────────────
test('formatRecapMessage renders a short Persian message with Persian digits', () => {
  const recap = buildMonthlyRecap([
    event('t1', '2026-11-01T10:00:00Z'),
    event('t1', '2026-11-02T10:00:00Z'),
    event('t2', '2026-11-03T10:00:00Z'),
  ], { month: '2026-11', tracks, limit: 2 })!;
  const message = formatRecapMessage(recap);

  assert.ok(message.includes('۱۴۰۵'), 'the year is rendered with Persian digits');
  assert.ok(message.includes('آهنگ یک'));
  assert.ok(message.includes('خواننده الف'));
  assert.ok(message.includes('۲'), 'play counts use Persian digits');
  assert.ok(!/\d/.test(message), 'no ASCII digits leak into the message');
  assert.ok(message.length < 600, 'the message stays short enough for Telegram');
});

test('formatRecapMessage degrades gracefully for a recap with no top entries', () => {
  const empty = {
    key: '2026-11',
    year: 2026,
    month: 11,
    totalPlays: 0,
    distinctTracks: 0,
    distinctArtists: 0,
    listeningSeconds: 0,
    topTracks: [],
    topArtists: [],
  };
  const message = formatRecapMessage(empty);
  assert.ok(message.includes('۱۴۰۵'));
  assert.ok(message.length > 0);
});
