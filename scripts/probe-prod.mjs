#!/usr/bin/env node
/**
 * Synthetic production probe: health, cover delivery, audio Range delivery and
 * Hot CORS preflight. Exits non-zero on any failed check and prints one JSON
 * summary line per run (cron-friendly).
 *
 * Usage: node scripts/probe-prod.mjs [--base https://kanzhe.ir] [--hot https://dl.kanzhe.ir]
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const BASE = String(args.base || 'https://kanzhe.ir').replace(/\/+$/, '');
const HOT = String(args.hot || 'https://dl.kanzhe.ir').replace(/\/+$/, '');
const TIMEOUT_MS = 20_000;
const checks = [];
const record = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

async function req(url, init = {}, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 500 * (i + 1)));
    }
  }
  throw lastError;
}

async function main() {
  // 1) health/ready
  const ready = await req(`${BASE}/api/v1/readyz`);
  const readyBody = await ready.json().catch(() => ({}));
  record('api.readyz', ready.ok && readyBody.ok === true && readyBody.db === true, `HTTP ${ready.status}`);

  // 2) a page of public tracks drives the remaining checks
  const listRes = await req(`${BASE}/api/v1/tracks?limit=25`);
  const list = await listRes.json().catch(() => ({}));
  const tracks = Array.isArray(list.tracks) ? list.tracks : [];
  record('api.tracks', listRes.ok && tracks.length > 0, `HTTP ${listRes.status} count=${tracks.length}`);
  if (tracks.length === 0) return;
  const sample = [tracks[0], tracks[Math.floor(tracks.length / 2)], tracks[tracks.length - 1]];

  // 3) cover image (origin or Hot rewrite) returns 200 image/*
  for (const [i, t] of sample.entries()) {
    const cover = typeof t.coverUrl === 'string' && t.coverUrl ? t.coverUrl : null;
    if (!cover) { record(`cover.${i}`, false, 'missing coverUrl'); continue; }
    const url = cover.startsWith('http') ? cover : `${BASE}${cover}`;
    const res = await req(url, { method: 'HEAD' }).catch(() => null);
    const ctype = res?.headers.get('content-type') || '';
    record(`cover.${i}`, Boolean(res && res.ok && ctype.startsWith('image/')), `HTTP ${res?.status} ${ctype} ${url.slice(0, 60)}`);
  }

  // 4) audio stream Range support (two tracks)
  for (const [i, t] of sample.slice(0, 2).entries()) {
    const url = `${BASE}/api/v1/stream/${encodeURIComponent(t.id)}`;
    let res;
    try {
      res = await req(url, { headers: { Range: 'bytes=0-1023', Origin: BASE } });
      const body = await res.arrayBuffer();
      const ctype = res.headers.get('content-type') || '';
      record(`stream.${i}`, res.status === 206 && body.byteLength <= 1024 && ctype.length > 0,
        `HTTP ${res.status} bytes=${body.byteLength} ${ctype}`);
    } catch (err) {
      record(`stream.${i}`, false, `error: ${err.name}`);
    }
  }

  // 5) Hot CORS preflight must allow Range + If-Range and return ACAO
  const pre = await req(`${HOT}/?probe=${Date.now()}`, {
    method: 'OPTIONS',
    headers: {
      Origin: BASE,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'range,if-range',
    },
  }).catch(() => null);
  const allowHeaders = (pre?.headers.get('access-control-allow-headers') || '').toLowerCase();
  const acao = pre?.headers.get('access-control-allow-origin') || '';
  record('hot.cors', Boolean(pre && pre.status === 204 && acao && allowHeaders.includes('range') && allowHeaders.includes('if-range')),
    `HTTP ${pre?.status} ACAO=${acao || '-'} allow=${allowHeaders || '-'}`);

  const failed = checks.filter((c) => !c.ok);
  const output = { ok: failed.length === 0, checkedAt: new Date().toISOString(), base: BASE, hot: HOT, checks };
  console.log(JSON.stringify(output));
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  const cause = err && typeof err === 'object' && 'cause' in err && err.cause ? ` (${err.cause.code || err.cause.message || 'cause'})` : '';
  console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message + cause : String(err) }));
  process.exit(1);
});
