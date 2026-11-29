import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateMediaUrl,
  parseYtdlpJson,
  InvalidMediaUrlError,
  resolveMediaWithYtdlp,
  listChannelOrPlaylistWithYtdlp,
  YtdlpUnavailableError,
} from './ytdlp-worker';

test('validateMediaUrl accepts YouTube, YouTube Music and SoundCloud URLs', () => {
  assert.equal(validateMediaUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ').hostname, 'www.youtube.com');
  assert.equal(validateMediaUrl('https://www.youtube.com/channel/UCAlNRreMmvbkNobqs7LeFTw').pathname, '/channel/UCAlNRreMmvbkNobqs7LeFTw');
  assert.equal(validateMediaUrl('https://youtu.be/dQw4w9WgXcQ').hostname, 'youtu.be');
  assert.equal(validateMediaUrl('https://music.youtube.com/watch?v=abc').hostname, 'music.youtube.com');
  assert.equal(validateMediaUrl('https://soundcloud.com/artist/track').hostname, 'soundcloud.com');
});

test('validateMediaUrl rejects private/arbitrary hosts and non-http protocols', () => {
  assert.throws(() => validateMediaUrl('http://127.0.0.1:4001/secret'), InvalidMediaUrlError);
  assert.throws(() => validateMediaUrl('file:///etc/passwd'), InvalidMediaUrlError);
  assert.throws(() => validateMediaUrl('https://evil.example.com/track.mp3'), InvalidMediaUrlError);
  assert.throws(() => validateMediaUrl('not-a-url'), InvalidMediaUrlError);
});

test('parseYtdlpJson extracts title, artist, duration, streamUrl and source', () => {
  const yt = parseYtdlpJson(
    JSON.stringify({
      id: 'abc123',
      title: 'شب مهتاب',
      artist: 'داریوش',
      duration: 245.6,
      url: 'https://rr1---sn.googlevideo.com/videoplayback?mime=audio/mp4',
      thumbnail: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
    }),
    new URL('https://www.youtube.com/watch?v=abc123'),
  );
  assert.equal(yt.title, 'شب مهتاب');
  assert.equal(yt.artist, 'داریوش');
  assert.equal(yt.duration, 246);
  assert.equal(yt.source, 'YOUTUBE');
  assert.equal(yt.externalId, 'abc123');
});

test('resolveMediaWithYtdlp throws YtdlpUnavailableError when binary is missing', async () => {
  const prev = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = 'nonexistent-ytdlp-binary-xyz-999';
  try {
    await assert.rejects(
      () => resolveMediaWithYtdlp('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      YtdlpUnavailableError,
    );
  } finally {
    if (prev === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = prev;
  }
});

test('listChannelOrPlaylistWithYtdlp rejects disallowed hosts', async () => {
  await assert.rejects(
    () => listChannelOrPlaylistWithYtdlp('https://evil.example.com/channel/123'),
    InvalidMediaUrlError,
  );
});
