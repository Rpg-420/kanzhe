import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSpotifyEmbedHtml, parseSpotifyUrl } from './spotify-crawler';

test('parseSpotifyUrl parses track, album, playlist, artist and intl URLs', () => {
  assert.deepEqual(
    parseSpotifyUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc'),
    { kind: 'track', id: '4cOdK2wGLETKBW3PvgPWqT' },
  );
  assert.deepEqual(
    parseSpotifyUrl('https://open.spotify.com/intl-fa/album/1A2B3C4D5E'),
    { kind: 'album', id: '1A2B3C4D5E' },
  );
  assert.deepEqual(
    parseSpotifyUrl('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'),
    { kind: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' },
  );
  assert.equal(parseSpotifyUrl('https://youtube.com/watch?v=123'), null);
});

test('parseSpotifyEmbedHtml extracts __NEXT_DATA__ playlist/album trackList', () => {
  const html = `
    <html><body>
      <script id="__NEXT_DATA__" type="application/json">
        {"props":{"pageProps":{"state":{"data":{"entity":{
          "name":"Night Vibes",
          "subtitle":"Various Artists",
          "coverArt":{"sources":[{"url":"https://i.scdn.co/image/cover1"}]},
          "trackList":[
            {"uri":"spotify:track:t1","title":"Midnight City","subtitle":"M83","duration":243000},
            {"uri":"spotify:track:t2","title":"Starboy","subtitle":"The Weeknd","duration":230000}
          ]
        }}}}}}
      </script>
    </body></html>
  `;
  const res = parseSpotifyEmbedHtml(html, 'playlist', 'pl1');
  assert.ok(res);
  assert.equal(res.title, 'Night Vibes');
  assert.equal(res.tracks.length, 2);
  assert.equal(res.tracks[0]?.title, 'Midnight City');
  assert.equal(res.tracks[0]?.artist, 'M83');
  assert.equal(res.tracks[0]?.duration, 243);
});
