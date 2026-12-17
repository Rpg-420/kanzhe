import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateShowInput,
  validateEpisodeInput,
  validateAttachInput,
  orderEpisodes,
  DEFAULT_PODCAST_SOURCE,
  cleanXmlText,
  parseDurationSeconds,
  parsePodcastRss,
  stableEpisodeExternalId,
  publicShow,
  type EpisodeForOrdering,
} from './podcasts';

/* ── show input ─────────────────────────────────────────────────────────── */

test('a show needs a non-blank title and gets the default source', () => {
  const parsed = validateShowInput({ title: '  پادکست من  ' });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.value, { title: 'پادکست من', source: DEFAULT_PODCAST_SOURCE });
});

test('show optional fields are trimmed and preserved', () => {
  const parsed = validateShowInput({
    title: 'X', source: '  RSS  ', description: '  توضیح  ', coverUrl: '  https://img  ', externalId: '  ext-1  ',
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.value, {
    title: 'X', source: 'RSS', description: 'توضیح', coverUrl: 'https://img', externalId: 'ext-1',
  });
});

test('show rejects blank/missing titles and wrong types', () => {
  for (const body of [null, undefined, {}, { title: '' }, { title: '   ' }, { title: 42 }]) {
    assert.equal(validateShowInput(body).ok, false, JSON.stringify(body));
  }
});

test('show rejects non-string optional fields', () => {
  assert.equal(validateShowInput({ title: 'X', description: 5 }).ok, false);
  assert.equal(validateShowInput({ title: 'X', coverUrl: {} }).ok, false);
  assert.equal(validateShowInput({ title: 'X', externalId: true }).ok, false);
  assert.equal(validateShowInput({ title: 'X', source: 7 }).ok, false);
});

test('blank optional strings are omitted, not stored as empty values', () => {
  const parsed = validateShowInput({ title: 'X', description: '   ', coverUrl: '', externalId: null, source: '' });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.value, { title: 'X', source: DEFAULT_PODCAST_SOURCE });
});

/* ── episode input ──────────────────────────────────────────────────────── */

test('a minimal episode needs only a title', () => {
  const parsed = validateEpisodeInput({ title: '  قسمت pertama  ' });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.value, { title: 'قسمت pertama' });
});

test('episode parses publishedAt from a Date or an ISO string', () => {
  const date = new Date('2026-05-01T10:00:00.000Z');
  const fromDate = validateEpisodeInput({ title: 'E', publishedAt: date });
  assert.equal(fromDate.ok, true);
  assert.equal((fromDate.ok && fromDate.value.publishedAt?.toISOString()), date.toISOString());

  const fromString = validateEpisodeInput({ title: 'E', publishedAt: '2026-05-01T10:00:00.000Z' });
  assert.equal(fromString.ok, true);
  assert.equal((fromString.ok && fromString.value.publishedAt?.toISOString()), date.toISOString());
});

test('episode rejects an invalid publishedAt', () => {
  for (const value of ['not-a-date', '2026-99-99', {}, 12345]) {
    assert.equal(validateEpisodeInput({ title: 'E', publishedAt: value }).ok, false, JSON.stringify(value));
  }
});

test('episode duration must be a non-negative integer', () => {
  assert.equal(validateEpisodeInput({ title: 'E', duration: 0 }).ok, true);
  assert.equal(validateEpisodeInput({ title: 'E', duration: 3600 }).ok, true);
  for (const value of [-1, 1.5, '10', NaN, Infinity]) {
    assert.equal(validateEpisodeInput({ title: 'E', duration: value }).ok, false, JSON.stringify(value));
  }
});

test('episode keeps text fields only when provided', () => {
  const parsed = validateEpisodeInput({
    title: 'E', description: '  د  ', coverUrl: ' https://c ', streamUrl: ' https://s ', trackId: ' trk ', externalId: ' ep-1 ',
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.value, {
    title: 'E', description: 'د', coverUrl: 'https://c', streamUrl: 'https://s', trackId: 'trk', externalId: 'ep-1',
  });
});

test('episode rejects blank titles and wrong-type optional fields', () => {
  assert.equal(validateEpisodeInput({ title: '  ' }).ok, false);
  assert.equal(validateEpisodeInput({ title: 'E', streamUrl: 9 }).ok, false);
  assert.equal(validateEpisodeInput({ title: 'E', trackId: [] }).ok, false);
  assert.equal(validateEpisodeInput({ title: 'E', duration: null, publishedAt: null }).ok, true);
});

/* ── attach input ───────────────────────────────────────────────────────── */

test('attach requires a real, non-blank track id', () => {
  for (const body of [null, {}, { trackId: '' }, { trackId: '  ' }, { trackId: 12 }]) {
    assert.equal(validateAttachInput(body).ok, false, JSON.stringify(body));
  }
  const parsed = validateAttachInput({ trackId: '  track-1  ' });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ok && parsed.value, { trackId: 'track-1' });
});

/* ── episode ordering ───────────────────────────────────────────────────── */

function ep(id: string, publishedAt: EpisodeForOrdering['publishedAt'], createdAt?: string): EpisodeForOrdering & { id: string } {
  return { id, publishedAt, createdAt };
}

test('episodes are ordered by publishedAt descending, undated last', () => {
  const rows = [
    ep('old', '2024-01-01T00:00:00Z'),
    ep('undated', null),
    ep('new', '2026-01-01T00:00:00Z'),
    ep('mid', '2025-01-01T00:00:00Z'),
  ];
  assert.deepEqual(orderEpisodes(rows).map((e) => e.id), ['new', 'mid', 'old', 'undated']);
});

test('ordering accepts Date objects and does not mutate its input', () => {
  const rows = [ep('a', new Date('2025-01-01')), ep('b', new Date('2026-01-01'))];
  const snapshot = rows.map((r) => r.id);
  const out = orderEpisodes(rows);
  assert.deepEqual(out.map((e) => e.id), ['b', 'a']);
  assert.deepEqual(rows.map((r) => r.id), snapshot);
  assert.notEqual(out, rows); // a new array, never the same reference
});

test('equal publishedAt breaks ties on createdAt descending, then input order', () => {
  const pub = '2026-01-01T00:00:00Z';
  const rows = [
    { id: 'first', publishedAt: pub, createdAt: '2026-01-02T00:00:00Z' },
    { id: 'second', publishedAt: pub, createdAt: '2026-01-03T00:00:00Z' },
    { id: 'third', publishedAt: pub, createdAt: '2026-01-01T00:00:00Z' },
    { id: 'fourth', publishedAt: pub, createdAt: '2026-01-03T00:00:00Z' },
  ];
  assert.deepEqual(orderEpisodes(rows).map((e) => e.id), ['second', 'fourth', 'first', 'third']);
});

test('undated episodes also sort among themselves by createdAt', () => {
  const rows = [
    ep('u-old', null, '2025-01-01T00:00:00Z'),
    ep('u-new', null, '2026-01-01T00:00:00Z'),
    ep('dated', '2020-01-01T00:00:00Z'),
  ];
  assert.deepEqual(orderEpisodes(rows).map((e) => e.id), ['dated', 'u-new', 'u-old']);
});

/* ── RSS feed parsing ───────────────────────────────────────────────────── */

test('cleanXmlText unescapes entities and strips tags and CDATA', () => {
  assert.equal(cleanXmlText('<![CDATA[Hello &amp; World]]>'), 'Hello & World');
  assert.equal(cleanXmlText('<b>Title</b> with &quot;quotes&#39;'), 'Title with "quotes\'');
});

test('parseDurationSeconds handles seconds, MM:SS and HH:MM:SS', () => {
  assert.equal(parseDurationSeconds('3600'), 3600);
  assert.equal(parseDurationSeconds('45:30'), 45 * 60 + 30);
  assert.equal(parseDurationSeconds('01:15:20'), 3600 + 15 * 60 + 20);
  assert.equal(parseDurationSeconds('invalid'), undefined);
});

test('parsePodcastRss extracts show metadata and episode items', () => {
  const sampleRss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title><![CDATA[رادیو تراک]]></title>
    <description>یک پادکست شنیدنی فارسی</description>
    <itunes:image href="https://example.com/show-cover.jpg" />
    <item>
      <title>قسمت اول: آغاز ماجرا</title>
      <description><![CDATA[توضیحات قسمت اول]]></description>
      <pubDate>Wed, 15 Oct 2026 12:00:00 GMT</pubDate>
      <enclosure url="https://example.com/audio/ep1.mp3" type="audio/mpeg" length="12345" />
      <guid>ep-1-guid</guid>
      <itunes:duration>45:10</itunes:duration>
      <itunes:image href="https://example.com/ep1-cover.jpg" />
    </item>
  </channel>
</rss>`;

  const result = parsePodcastRss(sampleRss, 'https://example.com/feed.xml');
  assert.equal(result.show.title, 'رادیو تراک');
  assert.equal(result.show.description, 'یک پادکست شنیدنی فارسی');
  assert.equal(result.show.coverUrl, 'https://example.com/show-cover.jpg');
  assert.equal(result.show.source, 'RSS');
  assert.equal(result.show.externalId, 'https://example.com/feed.xml');

  assert.equal(result.episodes.length, 1);
  const ep1 = result.episodes[0];
  assert.equal(ep1.title, 'قسمت اول: آغاز ماجرا');
  assert.equal(ep1.description, 'توضیحات قسمت اول');
  assert.equal(ep1.externalId, 'ep-1-guid');
  assert.equal(ep1.streamUrl, 'https://example.com/audio/ep1.mp3');
  assert.equal(ep1.duration, 45 * 60 + 10);
  assert.equal(ep1.coverUrl, 'https://example.com/ep1-cover.jpg');
  assert.equal(ep1.publishedAt?.toISOString(), '2026-10-15T12:00:00.000Z');
});

test('episode dedupe key survives a re-import of the same feed', () => {
  // A feed with no <guid> produced a fresh row on every import; the enclosure URL
  // is the stable key, and title+date is the fallback when even that is missing.
  assert.equal(stableEpisodeExternalId({ externalId: 'ep-1', streamUrl: 'https://x/1.mp3' }), 'ep-1');
  assert.equal(stableEpisodeExternalId({ externalId: '  ep-1  ' }), 'ep-1');
  assert.equal(stableEpisodeExternalId({ streamUrl: 'https://x/1.mp3' }), 'url:https://x/1.mp3');
  assert.equal(
    stableEpisodeExternalId({ title: 'قسمت ۱', publishedAt: new Date('2026-10-15T12:00:00Z') }),
    'ep:قسمت ۱|' + new Date('2026-10-15T12:00:00Z'),
  );
  assert.equal(stableEpisodeExternalId({}), 'ep:episode|');
});

test('publicShow hides the upstream externalId/feed URL', () => {
  const show = publicShow({
    id: 'show-1',
    title: 'نمایش',
    description: 'توضیح',
    coverUrl: null,
    source: 'RSS',
    externalId: 'https://private.example/feed.xml',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    episodeCount: 3,
  });
  assert.equal('externalId' in show, false);
  assert.deepEqual(Object.keys(show).sort(), [
    'coverUrl', 'createdAt', 'description', 'episodeCount', 'id', 'source', 'title',
  ]);
});
