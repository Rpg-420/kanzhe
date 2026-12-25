import assert from 'node:assert/strict';
import test from 'node:test';
import fastify from 'fastify';
import {
  computeLiveStationSlot,
  isUnairableTrack,
  LIVE_RADIO_STATIONS,
  normalizeTrackTitle,
  resetRadioListeners,
  selectStationPool,
  trackMatchesStation,
  registerLiveRadioRoutes,
  type LiveRadioStationDef,
  type StationArm,
  type StationCandidate,
} from './live-radio';

test('computeLiveStationSlot returns deterministic currentTrack and elapsedSeconds', () => {
  const tracks = [
    { id: 't1', duration: 100 },
    { id: 't2', duration: 200 },
    { id: 't3', duration: 150 },
  ];
  const slot = computeLiveStationSlot(tracks, 120_000);
  assert.equal(slot.currentIndex, 1);
  assert.equal(slot.currentTrack?.id, 't2');
  assert.equal(slot.elapsedSeconds, 20);
  assert.deepEqual(slot.upNext.map((t) => t.id), ['t3', 't1']);
});

test('computeLiveStationSlot handles empty tracklists safely', () => {
  const slot = computeLiveStationSlot([], 10_000);
  assert.equal(slot.currentIndex, -1);
  assert.equal(slot.currentTrack, null);
  assert.equal(slot.elapsedSeconds, 0);
  assert.deepEqual(slot.upNext, []);
});

test('a station never plays an import artefact or a genre billed as an artist', () => {
  // The radio card read «دانلود ریمیکس سلامتی چشات» by «rock» for weeks.
  assert.equal(isUnairableTrack({ title: 'دانلود ریمیکس سلامتی چشات', artistName: 'rock' }), true);
  assert.equal(isUnairableTrack({ title: 'عشق دور', artistName: 'rock' }), true);
  assert.equal(isUnairableTrack({ title: 'عشق دور', artistName: 'سنتی' }), true);
  assert.equal(isUnairableTrack({ title: 'https://example.com/a.mp3', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'song.mp3', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: '', artistName: 'پارسا' }), true);
  // …and still keeps real rows.
  assert.equal(isUnairableTrack({ title: 'عشق دور', artistName: 'پارسا' }), false);
  assert.equal(isUnairableTrack({ title: 'Cherka Be Cherka', artistName: 'Pishro Howrami' }), false);
});

test('the junk-title guard uses a Unicode-aware word boundary', () => {
  assert.equal(isUnairableTrack({ title: 'دانلود', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'دانلود ریمیکس سلامتی چشات', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: '  دانلود  آهنگ', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'Download Now', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'دانلودر', artistName: 'پارسا' }), false);
  assert.equal(isUnairableTrack({ title: 'dl', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'dlove', artistName: 'پارسا' }), false);
});

/* ── station pool engine ─────────────────────────────────────────────────── */

const cand = (id: string, over: Partial<StationCandidate> = {}): StationCandidate => ({
  id,
  title: `Track ${id}`,
  artistName: `Artist ${id}`,
  genre: null,
  albumTitle: null,
  source: 'AUDIUS',
  duration: 180,
  coverUrl: null,
  ...over,
});

const testDef = (
  arms: StationArm[],
  over: Partial<LiveRadioStationDef> = {},
): LiveRadioStationDef => ({
  slug: 'test-station',
  nameFa: 'تست',
  nameEn: 'Test',
  subtitleFa: '',
  subtitleEn: '',
  color: '#000000',
  tagsFa: [],
  tagsEn: [],
  dayparts: [],
  arms,
  perArtist: 2,
  seed: 7,
  ...over,
});

test('the five stations keep their slugs and carry complete tags/dayparts', () => {
  assert.deepEqual(
    LIVE_RADIO_STATIONS.map((s) => s.slug),
    ['persian-pop', 'hiphop-night', 'chill-lofi', 'road-nostalgia', 'party-dance'],
  );
  for (const station of LIVE_RADIO_STATIONS) {
    assert.ok(station.tagsFa.length > 0, `${station.slug} needs Persian chips`);
    assert.equal(station.tagsFa.length, station.tagsEn.length, `${station.slug} tag arrays must align`);
    assert.ok(station.dayparts.length > 0, `${station.slug} needs a daypart`);
    assert.ok(station.arms.length > 0, `${station.slug} needs at least one curated arm`);
    assert.ok(station.perArtist >= 1);
  }
});

test('normalizeTrackTitle folds remaster/take/live variants into one song', () => {
  assert.equal(normalizeTrackTitle('Elsa'), 'elsa');
  assert.equal(normalizeTrackTitle('Elsa (Remastered)'), 'elsa');
  assert.equal(normalizeTrackTitle('Elsa [Live]'), 'elsa');
  assert.equal(normalizeTrackTitle('Elsa - Take 4'), 'elsa');
  assert.equal(normalizeTrackTitle('Elsa - Remastered Stereo 2025'), 'elsa');
  assert.notEqual(normalizeTrackTitle('Elsa 2'), normalizeTrackTitle('Elsa'));
});

test('trackMatchesStation uses exact arms and never the old loose keywords', () => {
  const def = testDef([
    { sources: ['radiojavan'], excludeArtists: ['Amir Tataloo'] },
    { sources: ['AUDIUS'], genres: ['Lo-Fi', 'Ambient'] },
  ]);
  assert.equal(trackMatchesStation(def, cand('a', { source: 'radiojavan', artistName: 'Reza Sadeghi' })), true);
  assert.equal(trackMatchesStation(def, cand('b', { source: 'radiojavan', artistName: 'amir tataloo' })), false);
  // The old regex matched «Bill Evans» (jazz, APARAT) on the Persian pop station.
  assert.equal(trackMatchesStation(def, cand('c', { source: 'APARAT', artistName: 'Bill Evans', title: 'Waltz for Debby' })), false);
  assert.equal(trackMatchesStation(def, cand('d', { source: 'AUDIUS', genre: 'lo-fi' })), true);
  assert.equal(trackMatchesStation(def, cand('e', { source: 'AUDIUS', genre: 'Rock' })), false);
});

test('the real persian-pop station excludes jazz and rap, and keeps Persian pop', () => {
  const persianPop = LIVE_RADIO_STATIONS.find((s) => s.slug === 'persian-pop')!;
  assert.equal(trackMatchesStation(persianPop, cand('jazz', { source: 'APARAT', artistName: 'Bill Evans', title: 'Waltz for Debby' })), false);
  assert.equal(trackMatchesStation(persianPop, cand('pop', { source: 'radiojavan', artistName: 'Reza Sadeghi' })), true);
  assert.equal(trackMatchesStation(persianPop, cand('rap', { source: 'radiojavan', artistName: 'Amir Tataloo' })), false);
  assert.equal(trackMatchesStation(persianPop, cand('old', { source: 'radiojavan', artistName: 'Hayedeh' })), false);

  const chill = LIVE_RADIO_STATIONS.find((s) => s.slug === 'chill-lofi')!;
  assert.equal(trackMatchesStation(chill, cand('jazz2', { source: 'APARAT', artistName: 'Bill Evans Trio' })), true);
  assert.equal(trackMatchesStation(chill, cand('p', { source: 'radiojavan', artistName: 'Reza Sadeghi' })), false);

  const hiphop = LIVE_RADIO_STATIONS.find((s) => s.slug === 'hiphop-night')!;
  assert.equal(trackMatchesStation(hiphop, cand('em', { source: 'APARAT', artistName: 'Eminem' })), true);
  assert.equal(trackMatchesStation(hiphop, cand('t', { source: 'radiojavan', artistName: 'TM Bax' })), true);
  assert.equal(trackMatchesStation(hiphop, cand('j', { source: 'APARAT', artistName: 'Bill Evans' })), false);
});

test('selectStationPool is deterministic, dedupes song variants and never falls back to unrelated rows', () => {
  const def = testDef([{ sources: ['radiojavan'] }]);
  const candidates = [
    cand('1', { source: 'radiojavan', artistName: 'Reza Sadeghi', title: 'Elsa' }),
    cand('2', { source: 'radiojavan', artistName: 'Reza Sadeghi', title: 'Elsa (Remastered)' }),
    cand('3', { source: 'radiojavan', artistName: 'Reza Sadeghi', title: 'Elsa - Take 2' }),
    cand('4', { source: 'radiojavan', artistName: 'Googoosh', title: 'Pardeh' }),
    cand('5', { source: 'APARAT', artistName: 'Bill Evans', title: 'Waltz for Debby' }),
  ];
  const first = selectStationPool(candidates, def, 10);
  const second = selectStationPool([...candidates].reverse(), def, 10);
  assert.deepEqual(first.map((t) => t.id), second.map((t) => t.id));
  const elsaRows = first.filter((t) => normalizeTrackTitle(t.title) === 'elsa');
  assert.equal(elsaRows.length, 1, 'three versions of Elsa collapse to one');
  assert.ok(first.some((t) => t.id === '4'));
  assert.equal(first.some((t) => t.id === '5'), false, 'the jazz row never enters a radiojavan station');

  // Nothing matches: the station is empty rather than filled with random archive rows.
  assert.deepEqual(selectStationPool([cand('j', { source: 'APARAT', artistName: 'Bill Evans' })], def, 10), []);
  assert.deepEqual(selectStationPool([cand('junk', { source: 'radiojavan', title: 'دانلود آهنگ', artistName: 'rock' })], def, 10), []);
});

test('selectStationPool caps one artist per pass so a rare artist is not crowded out', () => {
  const def = testDef([{ sources: ['radiojavan'] }], { perArtist: 2 });
  const prolific = Array.from({ length: 6 }, (_, i) =>
    cand(`a${i}`, { source: 'radiojavan', artistName: 'Prolific', title: `Song ${i}` }),
  );
  const pool = selectStationPool(
    [...prolific, cand('b0', { source: 'radiojavan', artistName: 'Rare', title: 'Only One' })],
    def,
    3,
  );
  assert.equal(pool.length, 3);
  assert.ok(pool.some((t) => t.id === 'b0'), 'Rare enters once Prolific hits its cap');
  assert.equal(pool.filter((t) => t.artistName === 'Prolific').length, 2);
});

test('selectStationPool relaxes the artist cap when the station would be too small', () => {
  const def = testDef([{ sources: ['radiojavan'] }], { perArtist: 1, seed: 9 });
  const rows = [0, 1, 2].map((i) =>
    cand(`a${i}`, { source: 'radiojavan', artistName: 'Solo Artist', title: `Song ${i}` }),
  );
  assert.equal(selectStationPool(rows, def, 10).length, 3);
});

test('the listener heartbeat counts unique clients, ignores repeats and rejects unknown stations', async () => {
  resetRadioListeners();
  const app = fastify();
  await registerLiveRadioRoutes(app);
  await app.ready();
  try {
    const beat = (slug: string, clientId: string) =>
      app.inject({ method: 'POST', url: `/api/v1/radio/stations/${slug}/listen`, payload: { clientId } });

    const first = await beat('persian-pop', 'client-a');
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().listeners, 1);

    const repeat = await beat('persian-pop', 'client-a');
    assert.equal(repeat.json().listeners, 1, 'the same client is one listener, not two');

    const second = await beat('persian-pop', 'client-b');
    assert.equal(second.json().listeners, 2);

    // Other stations have their own listener map.
    const other = await beat('chill-lofi', 'client-a');
    assert.equal(other.json().listeners, 1);

    const missing = await beat('no-such-station', 'client-a');
    assert.equal(missing.statusCode, 404);
    const missingGet = await app.inject({ method: 'GET', url: '/api/v1/radio/stations/no-such-station' });
    assert.equal(missingGet.statusCode, 404);
  } finally {
    resetRadioListeners();
    await app.close();
  }
});
