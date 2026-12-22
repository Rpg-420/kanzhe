import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import {
  verifySubsonicAuth, encodeAlbumId, decodeAlbumId, encodeArtistId, decodeArtistId,
  parseLrcLines, stripLrcTimestamps, toSubsonicXml, registerSubsonicRoutes,
} from './subsonic';

test('subsonic auth: token (md5(password+salt)), legacy p and enc:p', () => {
  const env = { user: 'kanzhe', password: 's3cret' };
  const salt = 'abc123';
  const token = crypto.createHash('md5').update('s3cret' + salt).digest('hex');
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', t: token, s: salt }, env), true);
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', t: token.toUpperCase(), s: salt }, env), true);
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', t: 'deadbeef', s: salt }, env), false);
  assert.equal(verifySubsonicAuth({ u: 'other', t: token, s: salt }, env), false);
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', p: 's3cret' }, env), true);
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', p: 'enc:' + Buffer.from('s3cret').toString('hex') }, env), true);
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', p: 'wrong' }, env), false);
  assert.equal(verifySubsonicAuth({ u: 'kanzhe', p: 's3cret' }, null), false);
});

test('subsonic ids round-trip including Persian names', () => {
  const album = encodeAlbumId('محسن یگانه', 'نفس‌های بی‌هدف');
  assert.deepEqual(decodeAlbumId(album), { artist: 'محسن یگانه', album: 'نفس‌های بی‌هدف' });
  assert.equal(decodeAlbumId('track-uuid'), null);
  const artist = encodeArtistId('Mohsen Yeganeh');
  assert.equal(decodeArtistId(artist), 'Mohsen Yeganeh');
  assert.equal(decodeArtistId('al_x'), null);
});

test('subsonic LRC parsing and stripping', () => {
  const lrc = '[00:12.50]سلام\n[01:02.00]دنیا';
  const lines = parseLrcLines(lrc);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].start, 12500);
  assert.equal(lines[0].value, 'سلام');
  assert.equal(lines[1].start, 62000);
  assert.equal(stripLrcTimestamps(lrc), 'سلام\nدنیا');
});

test('subsonic xml serializer', () => {
  const xml = toSubsonicXml({ status: 'failed', version: '1.16.1', type: 'kanzhe', serverVersion: '1.0.0', openSubsonic: true, error: { code: 50, message: 'no <auth>' } });
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /status="failed"/);
  assert.match(xml, /<error code="50" message="no &lt;auth&gt;"\/>/);
});

test('subsonic routes: ping json/xml, auth fail, extensions, form parser', async () => {
  process.env.SUBSONIC_USER = 'kanzhe';
  process.env.SUBSONIC_PASSWORD = 's3cret';
  const app = Fastify();
  await registerSubsonicRoutes(app);
  const salt = 'xyz';
  const token = crypto.createHash('md5').update('s3cret' + salt).digest('hex');
  const query = `u=kanzhe&t=${token}&s=${salt}&v=1.16.1&c=test`;
  const ok = await app.inject({ method: 'GET', url: `/rest/ping.view?${query}&f=json` });
  assert.equal(ok.statusCode, 200);
  const parsed = ok.json();
  assert.equal(parsed['subsonic-response'].status, 'ok');
  assert.equal(parsed['subsonic-response'].openSubsonic, true);
  assert.equal(parsed['subsonic-response'].version, '1.16.1');
  const xml = await app.inject({ method: 'GET', url: `/rest/ping?${query}` });
  assert.match(xml.body, /<subsonic-response/);
  assert.match(String(xml.headers['content-type']), /xml/);
  const bad = await app.inject({ method: 'GET', url: '/rest/ping?u=kanzhe&p=wrong&f=json' });
  assert.equal(bad.json()['subsonic-response'].status, 'failed');
  assert.equal(bad.json()['subsonic-response'].error.code, 50);
  const ext = await app.inject({ method: 'GET', url: '/rest/getOpenSubsonicExtensions?f=json' });
  assert.equal(ext.json()['subsonic-response'].status, 'ok');
  const form = await app.inject({ method: 'POST', url: '/rest/ping?f=json', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: `u=kanzhe&t=${token}&s=${salt}&v=1.16.1&c=test` });
  assert.equal(form.json()['subsonic-response'].status, 'ok');
  await app.close();
});
