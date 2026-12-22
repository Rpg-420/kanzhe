# Kanzhe edge proxy (Cloudflare Worker)

Drop-in replacement for the EU relay (`deploy/eu-relay`) used by the API:

| Endpoint | Purpose |
|---|---|
| `GET /health` | liveness (no secret) |
| `GET /relay?url=...` | proxy allowlisted upstreams (metadata APIs, Audius audio, covers), forwards `Range` and streams the body |
| `GET /yt-stream?id=...` | resolve a YouTube video via public Piped instances and stream its audio |
| `GET /yt-search-stream?q=...` | Piped search → first playable result → stream |

All non-health endpoints require `x-relay-secret: <RELAY_SECRET>`.

## Deploy (manual)
```bash
cd cloudflare-worker
npx wrangler deploy
npx wrangler secret put RELAY_SECRET   # paste a 32+ char random string
```
Then on the API server set:
```
EU_RELAY_URL=https://kanzhe-proxy.<your-subdomain>.workers.dev/relay
EU_RELAY_SECRET=<same secret>
```
and recreate the api container. Keeping the `/relay` suffix preserves the existing
callers' URL handling (`stream.ts`, `discover.ts`, `covers.ts`).

## Notes / limits
- Cloudflare Workers Free: ~100k requests/day and 10ms CPU per request. Network
  streaming is not CPU, but the Worker is meant for metadata, covers and the
  blocked-audio fallback — not for moving the whole archive. Once tracks are
  archived to Hot/Master, playback stops using this proxy entirely.
- Piped public instances are third-party and can go down; the worker tries both
  configured instances. YouTube audio quality through Piped is ~128kbps inside
  a muxed MP4 stream, so bulk archiving should extract audio with ffmpeg.

## Local tests
```bash
node --test cloudflare-worker/worker.test.mjs
```
