# Kanzhe Music Catalog

A multi-source catalog pipeline: **Melodify** (audio + the biggest Persian/foreign track data) + **Deezer / iTunes** (metadata, ISRC, covers) + **LRCLIB** (synced lyrics) + **Audius** (free streams) + **RadioJavan** (Persian).

It crawls metadata into a local SQLite catalog, mints permanent token-free CDN links for playback, and builds a static archive site you can open in the browser.

```
tools/music-catalog/
├── crawl.py              # crawler CLI (phases below)
├── store.py              # SQLite schema + upserts (tracks, artists, playlists, lyrics)
├── site.py               # builds site/index.html + site/data.js
├── site_template.html    # the archive UI (RTL, dark, player, lyrics drawer)
├── sources/
│   ├── melodify.py       # melodify.pw desktop API v9 client (+ handle → s1/s2 CDN)
│   └── public.py         # Deezer, iTunes, LRCLIB, Audius, RadioJavan API2
└── catalog.sqlite        # the archive (created on first run)
```

## Quick start

```bash
python crawl.py init                 # schema
python crawl.py run-all --minutes 60 # crawl everything for up to an hour
python site.py                       # build site/index.html
# open site/index.html in a browser
```

Melodify token resolution order: `--token-file`, `$MCAT_MELODIFY_TOKEN_FILE`, the default
scratch file, or `MCAT_MELODIFY_TOKEN` / `MCAT_MELODIFY_USER_ID` / `MCAT_MELODIFY_DEVICE_TOKEN`.
The token is **never** written to the repo or to the built site — the site uses the
token-free `s1/s2-cdn.melodify.pw` links (see below).

## Crawl phases (each idempotent; stop and re-run at will)

| phase | what it does |
|---|---|
| `artists --lang persian` | full Melodify artist list → `artists` table (`tracks_count`, followers, image) |
| `collections` | `getCollectionHome` → every category → `curated` playlists + user playlists |
| `collection-tracks --limit N --pages P` | tracks for the biggest un-fetched playlists |
| `trending` / `newest` | week/month charts + newest releases (persian + foreign) → chart playlists |
| `resolve --limit N` | mints the CDN signature for each track (see below) |
| `lyrics --limit N` | LRCLIB lookup by title/artist/duration → synced + plain lyrics |
| `enrich --limit N` | Deezer match → ISRC, cover, album |
| `artist-tracks --limit N` | every track of each artist not crawled yet |
| `stats` | counts of tracks / artists / playlists / lyrics / sigs / ISRC |

## How playback works (and why no token is in the site)

1. A track from the Melodify API carries `mp3s[].name` =
   `https://cdn.melodify.pw/handle/v2/tracks/<hash>/<quality>/<device_token>`.
2. `GET` that URL **without following redirects** → `307` with
   `Location: https://s1-cdn.melodify.pw/serve/v1/track/<hash>/<sig40>/track_<quality>.mp3`
   (`s1` for Iran, `s2` elsewhere; both work everywhere).
3. `<sig40>` is deterministic **per track hash**, identical for 96/160/320, and the
   resulting URL needs **no token, no query, no auth header** — only a browser
   `User-Agent` (Cloudflare rejects non-browser UAs with `1010`).
4. The crawler stores `(hash, sig)` and the site builds
   `https://s2-cdn.melodify.pw/serve/v1/track/<hash>/<sig>/track_160.mp3` on the fly,
   with a `s1` fallback on error.

The `handle` call is rate-limited to 500 per ~60 s window; the direct CDN hosts report no
rate-limit headers. Signature lifetime is not documented — if a link 403s, re-run
`crawl.py resolve` for new signatures.

## Sources at a glance

| source | key/account | audio | metadata | lyrics |
|---|---|---|---|---|
| Melodify | phone OTP → token + device_token | full 96/160/320 | full | encrypted (AES) — not used |
| Deezer | none | 30 s preview | full + ISRC | – |
| iTunes | none | 30 s preview | full + artwork | – |
| LRCLIB | none | – | – | synced + word-sync |
| Audius | none | full stream | full | some |
| RadioJavan API2 | desktop headers | full | full | synced |

## Notes

* Melodify's own lyrics are `[16B IV][AES-128-CBC]` with key `sha1("<uid>-<track_id>")[:16]`;
  this pipeline prefers LRCLIB so lyrics are not tied to the account.
* `site.py` writes compact JSON into `site/data.js` (tracks are arrays indexed from 0;
  playlists and artists reference track indices) — the page works from `file://`, no server.
* Nothing in the rest of the repo is imported or modified.
