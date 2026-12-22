import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRjTrackId,
  isRadioJavanMediaUrl,
  rjEnrichmentFromSong,
  rjLyricsFromSong,
  rjSyncedLyricsToLrc,
} from './radiojavan';

test('radiojavan host check accepts current and legacy mirrors', () => {
  assert.equal(isRadioJavanMediaUrl('https://host2.rjmda-ircontent.app/media/mp3/mp3-256/1-a.mp3'), true);
  assert.equal(isRadioJavanMediaUrl('https://host1.rjmedia-content.app/media/mp3/mp3-256/1-a.mp3'), true);
  assert.equal(isRadioJavanMediaUrl('https://assets.rjassets.com/static/x.jpg'), false);
  assert.equal(isRadioJavanMediaUrl('http://host1.rjmda-ircontent.app/x.mp3'), false);
});

test('extractRjTrackId reads numeric ids from old and new URLs', () => {
  assert.equal(extractRjTrackId('https://host1.rjmda-ircontent.app/media/mp3/mp3-256/9341-be4f13ce381849b.mp3'), 9341);
  assert.equal(extractRjTrackId('https://host2.rjmedia-content.app/media/mp3/aac-256/9304-abc.m4a'), 9304);
  assert.equal(extractRjTrackId('https://host1.rjmedia-content.app/media/mp3/salar-aghili-delnavaz/mp3_320.mp3'), null);
});

test('rjSyncedLyricsToLrc sorts and formats timestamps', () => {
  const lrc = rjSyncedLyricsToLrc([
    { time: 37, text: 'دوم' },
    { time: 33.85, text: 'اول' },
    { time: 'bad', text: 'skip' },
    { time: 40.15, text: '' },
  ]);
  assert.equal(lrc, '[00:33.85]اول\n[00:37.00]دوم');
  assert.equal(rjSyncedLyricsToLrc([]), null);
  assert.equal(rjSyncedLyricsToLrc(null), null);
});

test('rjLyricsFromSong prefers timed lyrics then plain', () => {
  assert.equal(rjLyricsFromSong({ lyric: 'plain', lyric_synced: [{ time: 1, text: 'synced' }] }), '[00:01.00]synced');
  assert.equal(rjLyricsFromSong({ lyric: ' plain text ', lyric_synced: [] }), 'plain text');
  assert.equal(rjLyricsFromSong({}), null);
});

test('rjEnrichmentFromSong maps album, year, photo, duration and quality', () => {
  const out = rjEnrichmentFromSong({
    duration: 250.462,
    album_album: 'Koohe Yakh',
    release_year: 1991,
    photo: 'https://d16wx3gfp94hzv.cloudfront.net/x.jpg',
    link: 'https://host1.rjmda-ircontent.app/media/mp3/mp3-256/9341-x.mp3',
    share_link: 'https://rj.app/m/bvGzWAlP',
    lyric: 'متن',
  });
  assert.deepEqual(out, {
    duration: 250,
    albumTitle: 'Koohe Yakh',
    releaseYear: 1991,
    coverUrl: 'https://d16wx3gfp94hzv.cloudfront.net/x.jpg',
    syncedLyrics: 'متن',
    qualityBitrate: 256,
    sourceUrl: 'https://rj.app/m/bvGzWAlP',
  });
});
