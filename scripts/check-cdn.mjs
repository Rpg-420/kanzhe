#!/usr/bin/env node
/**
 * Read-only CDN / Hot host verifier for docs/STORAGE-CDN-PLAN-FA.md.
 *
 * Checks, with real requests and no secrets:
 *   - TLS/reachability and a Range request (200/206, Content-Range, Accept-Ranges)
 *   - `Age` (proves a cache answered) and `Vary`
 *   - CORS: ACAO for the web origin on the media response + an OPTIONS preflight
 *   - whether a ?query string changes the answer (the free CDN drops queries)
 *   - optional 302 passthrough: does the CDN hand the redirect to the client
 *     (Location preserved) or follow it itself?
 *
 * Usage:
 *   node scripts/check-cdn.mjs --base https://dl2.kanzhe.ir [--path /robots.txt]
 *        [--origin https://kanzhe.ir] [--redirect-path /api/v1/stream/<id>] [--json]
 *
 * Exit 0 when every hard check passes (warnings allowed), 1 on a hard failure.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

const trimBase = (b) => b.replace(/\/+$/, '');

/** Classify a Range response. Pure, exported for tests. */
export function classifyRange(status, headers) {
  const get = (name) => headers.get(name);
  const checks = [];
  const okStatus = status === 206 || status === 200;
  checks.push({ check: 'range.status', status: okStatus ? 'ok' : 'fail', detail: `HTTP ${status}` });
  checks.push({
    check: 'range.contentRange',
    status: status === 206 ? (get('content-range') ? 'ok' : 'fail') : 'warn',
    detail: get('content-range') ?? `missing (HTTP ${status})`,
  });
  checks.push({
    check: 'range.acceptRanges',
    status: get('accept-ranges') === 'bytes' ? 'ok' : 'warn',
    detail: get('accept-ranges') ?? 'missing',
  });
  const age = get('age');
  checks.push({
    check: 'cache.age',
    status: age !== null ? 'ok' : 'warn',
    detail: age !== null ? `Age: ${age}` : 'no Age header (uncached or no edge cache)',
  });
  const vary = get('vary');
  checks.push({
    check: 'cache.vary',
    status: vary && /origin/i.test(vary) ? 'ok' : 'warn',
    detail: vary ?? 'missing',
  });
  return checks;
}

/** CORS checks for one origin. Pure, exported for tests. */
export function classifyCors(origin, acao) {
  if (!origin) return [{ check: 'cors.acao', status: 'skip', detail: 'no --origin given' }];
  const ok = acao === origin || acao === '*';
  return [{ check: 'cors.acao', status: ok ? 'ok' : 'fail', detail: acao ? `ACAO=${acao}` : `missing for ${origin}` }];
}

/** Decide how a redirect behaved. Pure, exported for tests. */
export function classifyRedirect(status, location, requested) {
  if (status === 200) {
    return [{ check: 'redirect.passthrough', status: 'warn', detail: 'edge followed the redirect itself (HTTP 200, no Location)' }];
  }
  if (status >= 300 && status < 400) {
    const absolute = location ? new URL(location, requested).toString() : null;
    return [{
      check: 'redirect.passthrough',
      status: absolute ? 'ok' : 'fail',
      detail: absolute ? `302 → ${absolute}` : `HTTP ${status} with no Location`,
    }];
  }
  return [{ check: 'redirect.passthrough', status: 'fail', detail: `HTTP ${status}` }];
}

export async function checkHost({ base, path: probePath = '/', origin = '', redirectPath = '', fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  if (!base) throw new Error('--base is required');
  const root = trimBase(base);
  const checks = [];
  const signal = () => AbortSignal.timeout(timeoutMs);

  // 1. Range request on the primary probe path.
  const rangeUrl = `${root}${probePath.startsWith('/') ? probePath : `/${probePath}`}`;
  try {
    const res = await fetchImpl(rangeUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-1023', ...(origin ? { Origin: origin } : {}) },
      signal: signal(),
    });
    await res.body?.cancel().catch(() => undefined);
    checks.push(...classifyRange(res.status, res.headers));
    checks.push(...classifyCors(origin, res.headers.get('access-control-allow-origin')));
    checks.push({ check: 'tls.reachable', status: 'ok', detail: `${new URL(rangeUrl).protocol}//${new URL(rangeUrl).host}` });
  } catch (err) {
    checks.push({ check: 'tls.reachable', status: 'fail', detail: `request failed: ${err?.message ?? 'network/TLS error'}` });
  }

  // 2. OPTIONS preflight.
  if (origin) {
    try {
      const res = await fetchImpl(rangeUrl, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' },
        signal: signal(),
      });
      await res.body?.cancel().catch(() => undefined);
      const acao = res.headers.get('access-control-allow-origin');
      const okStatus = res.status === 200 || res.status === 204 || res.status === 405; // 405 = no preflight needed for simple GET
      checks.push({
        check: 'cors.preflight',
        status: okStatus ? (acao === origin || acao === '*' ? 'ok' : 'warn') : 'fail',
        detail: `HTTP ${res.status}; ACAO=${acao ?? 'missing'}`,
      });
    } catch (err) {
      checks.push({ check: 'cors.preflight', status: 'warn', detail: `OPTIONS failed: ${err?.message ?? 'network error'}` });
    }
  }

  // 3. Query-string sensitivity (informational: the free CDN drops queries).
  try {
    const withQuery = await fetchImpl(`${rangeUrl}${rangeUrl.includes('?') ? '&' : '?'}probe=1`, {
      method: 'GET',
      headers: { Range: 'bytes=0-1023' },
      signal: signal(),
    });
    await withQuery.body?.cancel().catch(() => undefined);
    const without = checks.find((c) => c.check === 'range.status')?.detail ?? '';
    checks.push({
      check: 'query.stripped',
      status: 'info',
      detail: `with ?probe=1 → HTTP ${withQuery.status} (plain probe was ${without || 'unknown'})`,
    });
  } catch (err) {
    checks.push({ check: 'query.stripped', status: 'warn', detail: `query probe failed: ${err?.message ?? 'network error'}` });
  }

  // 4. Optional redirect passthrough probe.
  if (redirectPath) {
    const redirectUrl = `${root}${redirectPath.startsWith('/') ? redirectPath : `/${redirectPath}`}`;
    try {
      const res = await fetchImpl(redirectUrl, { method: 'GET', redirect: 'manual', signal: signal() });
      await res.body?.cancel().catch(() => undefined);
      checks.push(...classifyRedirect(res.status, res.headers.get('location'), redirectUrl));
    } catch (err) {
      checks.push({ check: 'redirect.passthrough', status: 'fail', detail: `redirect probe failed: ${err?.message ?? 'network error'}` });
    }
  }
  return { base: root, checks };
}

function printText(result) {
  const lines = [`check-cdn  ${result.base}`];
  for (const c of result.checks) lines.push(`  [${c.status.toUpperCase().padEnd(4)}] ${c.check.padEnd(24)} ${c.detail ?? ''}`);
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = await checkHost({
    base: typeof args.base === 'string' ? args.base : '',
    path: typeof args.path === 'string' ? args.path : '/',
    origin: typeof args.origin === 'string' ? args.origin : '',
    redirectPath: typeof args['redirect-path'] === 'string' ? args['redirect-path'] : '',
  });
  console.log(args.json ? JSON.stringify(result, null, 2) : printText(result));
  if (result.checks.some((c) => c.status === 'fail')) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`check-cdn failed: ${err.message}`);
    process.exit(1);
  });
}
