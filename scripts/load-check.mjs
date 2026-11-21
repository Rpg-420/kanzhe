/**
 * Tiny dependency-free load probe for a running API. Not a benchmark suite:
 * it checks that the public catalogue and room-state routes survive a modest
 * burst and prints p50/p95 latency so a regression is visible.
 *
 *   API_URL=http://127.0.0.1:4001 node scripts/load-check.mjs [requests] [concurrency]
 */
const base = (process.env.API_URL ?? 'http://127.0.0.1:4001').replace(/\/$/, '');
const total = Number(process.argv[2] ?? 100);
const concurrency = Math.max(1, Math.min(50, Number(process.argv[3] ?? 8)));
const paths = ['/api/v1/tracks?limit=50', '/api/v1/sources', '/api/v1/podcasts'];

const timings = [];
let failures = 0;
let next = 0;

async function worker() {
  while (next < total) {
    const index = next++;
    const path = paths[index % paths.length];
    const started = performance.now();
    try {
      const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) failures += 1;
      await response.arrayBuffer();
    } catch {
      failures += 1;
    }
    timings.push(performance.now() - started);
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
timings.sort((a, b) => a - b);
const at = (p) => timings[Math.min(timings.length - 1, Math.floor(timings.length * p))] ?? 0;
console.log(JSON.stringify({
  requests: total,
  concurrency,
  failures,
  p50ms: Math.round(at(0.5)),
  p95ms: Math.round(at(0.95)),
  maxms: Math.round(timings.at(-1) ?? 0),
}, null, 2));
process.exit(failures === 0 ? 0 : 1);
