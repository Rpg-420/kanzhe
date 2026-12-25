// Radio Kanzhe public API — Node 22+ native fetch + x-api-key.
// Run: KANZHE_API_KEY='kanzhe_…' node examples/node/fetch.mjs
// See examples/README.md for the required personal:write scope.

const base = (process.env.KANZHE_API_URL ?? 'http://localhost:4001').replace(/\/$/, '');
const key = process.env.KANZHE_API_KEY;
if (!key) {
  console.error('KANZHE_API_KEY is required (a kanzhe_… key with personal:write for playlists).');
  process.exit(1);
}

/** One helper for every call: x-api-key authenticates as the key's owner. */
async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'x-api-key': key,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${JSON.stringify(data)}`);
  return data;
}

// 1) Search tracks — GET /api/v1/tracks?q=
const query = process.env.KANZHE_QUERY ?? 'dariush';
const { tracks } = await api(`/api/v1/tracks?q=${encodeURIComponent(query)}&limit=5`);
console.log('search:', tracks.map((track) => `${track.id} — ${track.title}`).join('\n  '));

// 2) Track detail — GET /api/v1/tracks/:id
const id = process.env.KANZHE_TRACK_ID ?? tracks[0]?.id;
if (id) {
  const { track } = await api(`/api/v1/tracks/${encodeURIComponent(id)}`);
  console.log('track detail:', track.title, '—', track.artistName);
} else {
  console.log('track detail: no results; set KANZHE_TRACK_ID to inspect a known track.');
}

// 3) Create a playlist — POST /api/v1/playlists (needs the personal:write scope)
const { playlist } = await api('/api/v1/playlists', {
  method: 'POST',
  body: { title: 'API example playlist', description: 'Created with fetch', isPublic: false },
});
console.log('created playlist:', playlist.id, playlist.title);
