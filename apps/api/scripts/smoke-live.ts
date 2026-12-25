/**
 * Live smoke test — exercises the surfaces that need a real API + database:
 *
 *   cd apps/api && npx tsx scripts/smoke-live.ts     # API at http://localhost:4001
 *   SMOKE_API=http://localhost:4010/api/v1 npx tsx scripts/smoke-live.ts
 *
 * It creates a throwaway user/keys/hooks, runs the checks, and removes
 * everything it made. Not part of `npm test` (that suite is offline); run it
 * after `prisma migrate deploy` to confirm a deployment end-to-end.
 *
 * SAFETY: this script mutates a LIVE database. Set SMOKE_ALLOW_LIVE=1 to opt in
 * at all; the irreversible audit purge additionally requires
 * SMOKE_ALLOW_AUDIT_PURGE=1. Original config values (including whether the rows
 * existed) are captured before any check runs and restored in a `finally`
 * block, so cleanup happens even when an assertion or a fetch throws.
 *
 * Two things this script must respect about the API:
 *
 *  - Backup files carry their own format version. The dump is the contract, so
 *    the version is read from the response and asserted to be a positive
 *    integer — never hardcoded (a hardcoded 1 reported a healthy v3 dump as a
 *    failure).
 *  - Webhook targets and stream probes go through the SSRF guard
 *    (src/lib/url-guard.ts), which rejects loopback/private hosts. A receiver on
 *    this machine therefore cannot be registered, so those sections are skipped
 *    with a printed reason instead of failing the run.
 *
 * Every failing assertion prints what was expected and what came back.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { runSource } from '../src/sourcer';
import { backupKey, decryptBackup } from '../src/backup';
import { assertPublicUrl } from '../src/lib/url-guard';

const API = process.env.SMOKE_API ?? 'http://localhost:4001/api/v1';

/** Explicit opt-ins — neither has a "convenient" default. */
const LIVE_OPT_IN = 'SMOKE_ALLOW_LIVE';
const PURGE_OPT_IN = 'SMOKE_ALLOW_AUDIT_PURGE';
const optedIn = (v: string | undefined): boolean => v === '1' || v === 'true';
if (!optedIn(process.env[LIVE_OPT_IN])) {
  console.error('Refusing to run: this script changes live data (feature flags, audit window, throwaway rows).');
  console.error(`Set ${LIVE_OPT_IN}=1 to target ${API} explicitly. Nothing was changed.`);
  process.exit(2);
}
const allowAuditPurge = optedIn(process.env[PURGE_OPT_IN]);

const prisma = new PrismaClient();
let pass = 0;
let fail = 0;
let skipped = 0;
let abortCode = 0;

/** Mutable state so `finally` sees whatever the checks managed to create. */
type ConfigRow = { value: string; updatedAt: Date };
let originalRegistration: ConfigRow | null = null;
let originalRetention: ConfigRow | null = null;
let userId = '';
let taskId: string | null = null;
let whId: string | null = null;
let failHookId: string | null = null;
let keyId: string | null = null;

/** Early stop that still runs the cleanup in `finally`. */
class SmokeAbort extends Error {
  constructor(readonly code: number, msg: string) { super(msg); }
}

/** Best-effort cleanup: one failed delete must not hide the others. */
async function cleanup(): Promise<void> {
  const restore = async (key: string, row: ConfigRow | null) => {
    try {
      if (row) {
        await prisma.config.update({ where: { key }, data: { value: row.value, updatedAt: row.updatedAt } });
      } else {
        // Delete only rows this script created; a pre-existing row is restored above.
        await prisma.config.deleteMany({ where: { key } });
      }
    } catch (err) {
      console.warn(`cleanup: could not restore Config.${key}:`, message(err));
    }
  };
  await restore('registrationEnabled', originalRegistration);
  await restore('auditRetentionDays', originalRetention);

  const removals: Array<[string, () => unknown]> = [
    ['download task', () => taskId && prisma.downloadTask.deleteMany({ where: { id: taskId } })],
    ['dead webhook', () => failHookId && prisma.webhook.deleteMany({ where: { id: failHookId } })],
    ['webhook', () => whId && prisma.webhook.deleteMany({ where: { id: whId } })],
    ['bot api key', () => keyId && prisma.apiKey.deleteMany({ where: { id: keyId } })],
    ['throwaway user', () => userId && prisma.user.deleteMany({ where: { id: userId } })],
    ['audit entries', () => prisma.auditLog.deleteMany({ where: { actorEmail: email } })],
  ];
  for (const [label, remove] of removals) {
    try { await remove(); } catch (err) { console.warn(`cleanup: could not remove ${label}:`, message(err)); }
  }
  try { await prisma.$disconnect(); } catch { /* already disconnected */ }
}

/** Compact, single-line rendering of a response body for failure messages. */
const preview = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) return 'undefined';
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** An assertion. `detail` is required: a failure has to say why it failed. */
const ok = (name: string, cond: boolean, detail: string): void => {
  if (cond) {
    pass++;
    console.log('  OK  ', name);
    return;
  }
  fail++;
  console.log('  FAIL', name);
  console.log('        ', detail);
};

/** A section that cannot run against this target, with the reason spelled out. */
const skip = (name: string, why: string): void => {
  skipped++;
  console.log('  SKIP', name);
  console.log('        ', why);
};

/** Standard failure text for a request whose status/shape was wrong. */
const httpFailure = (
  expected: string,
  res: { status: number; data: any },
  extra = '',
): string => `expected ${expected}; got HTTP ${res.status} body=${preview(res.data)}${extra ? ` ${extra}` : ''}`;

async function j(method: string, path: string, body?: unknown, token?: string | null, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data: any = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data };
}

function listen(port: number): Promise<http.Server> {
  // Captures the payloads the API pushes to us.
  (globalThis as any).__inbox = [] as Array<{ event?: string; sig?: string }>;
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      try { (globalThis as any).__inbox.push({ event: JSON.parse(b).event, sig: req.headers['x-kanzhe-signature'] as string }); } catch { /* */ }
      res.writeHead(200); res.end('ok');
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

/**
 * Can this run register a receiver on the machine it runs from? The API's SSRF
 * guard rejects loopback/private hosts, so the answer decides whether the
 * webhook and probe sections can be exercised at all. It asks the API's own
 * helper rather than guessing, so the script and the server agree.
 */
async function publicReceiversAllowed(): Promise<{ allowed: boolean; reason: string }> {
  const probe = 'http://localhost:4599/hook';
  try {
    await assertPublicUrl(probe);
    return { allowed: true, reason: '' };
  } catch (err) {
    return { allowed: false, reason: `${probe} → ${message(err)}` };
  }
}

const email = `smoke-${Date.now()}@example.com`;
const year = new Date().getFullYear();
const inbox = () => (globalThis as any).__inbox as Array<{ event?: string; sig?: string }>;

console.log('\n== live smoke ==');
console.log(`API: ${API}`);

// Fail fast and clearly when nothing is listening: a raw ECONNREFUSED stack from
// the first assertion tells an operator nothing about what to fix.
try {
  const ping = await fetch(`${API}/config`);
  if (ping.status >= 500) throw new Error(`HTTP ${ping.status}`);
} catch (err) {
  console.log(`  FAIL cannot reach the API at ${API}`);
  console.log(`        ${message(err)}`);
  console.log('        Start it (`npm run dev:api`) with a migrated DATABASE_URL, then re-run.\n');
  await prisma.$disconnect();
  process.exit(1);
}

// Everything below runs inside try/finally so a thrown assertion or a network
// error still restores flags and removes the throwaway superadmin.
try {
const receivers = await publicReceiversAllowed();
if (!receivers.allowed) {
  console.log(`webhook/probe sections: SKIPPED — the API SSRF guard rejects loopback targets (${receivers.reason}).`);
  console.log('  Run this script from a host that can receive a public callback to cover them.');
}

// 1. public config
{
  const { status, data } = await j('GET', '/config');
  ok(
    'GET /config public flags',
    status === 200 && typeof data?.flags?.registrationEnabled === 'boolean',
    `expected HTTP 200 with {flags:{registrationEnabled:boolean}}; got HTTP ${status} body=${preview(data)}`,
  );
}

// 2. register + promote
const reg = await j('POST', '/auth/register', { email, password: 'Password123', displayName: 'Smoke Test' });
ok(
  'register returns token',
  reg.status === 200 && !!reg.data?.token,
  httpFailure('HTTP 200 with {token,user}', reg),
);
userId = reg.data?.user?.id;
const token: string = reg.data?.token;
if (!userId || !token) {
  throw new SmokeAbort(1, 'Cannot continue without a user + token; stopping here.');
}
await prisma.user.update({ where: { id: userId }, data: { role: 'superadmin' } });
{
  const meRes = await j('GET', '/auth/me', undefined, token);
  ok(
    'me is superadmin',
    meRes.data?.user?.role === 'superadmin',
    httpFailure('role=superadmin', meRes),
  );
}

// 3. API keys
const ck = await j('POST', '/admin/api-keys', { name: 'smoke-bot', scopes: ['read'] }, token);
ok(
  'create api key returns plaintext once',
  ck.status === 200 && typeof ck.data?.apiKey === 'string' && ck.data.apiKey.startsWith('kanzhe_'),
  httpFailure('HTTP 200 with apiKey starting "kanzhe_"', ck),
);
const rawKey: string = ck.data?.apiKey;
keyId = ck.data?.key?.id ?? null;
{
  const bot = await j('GET', '/auth/me', undefined, null, { 'x-api-key': rawKey });
  ok('x-api-key auth works (role bot)', bot.data?.user?.role === 'bot', httpFailure('role=bot', bot));
  const denied = await j('GET', '/admin/users', undefined, null, { 'x-api-key': rawKey });
  ok('bot key cannot reach admin route', denied.status === 403, httpFailure('HTTP 403', denied));
  const list = await j('GET', '/admin/api-keys', undefined, token);
  ok(
    'api key list hides hash',
    list.status === 200 && Array.isArray(list.data?.keys) && list.data.keys.every((k: any) => k.keyHash === undefined),
    httpFailure('HTTP 200 with keys[] and no keyHash field', list),
  );
}

// 3b. per-module ACL: a viewer can read but not write
{
  const v = await j('POST', '/auth/register', { email: `viewer-${Date.now()}@example.com`, password: 'Password123', displayName: 'Viewer' });
  const vToken: string = v.data?.token;
  const vId: string = v.data?.user?.id;
  if (!vId) {
    ok('ACL: viewer account created', false, httpFailure('HTTP 200 with user.id', v));
  } else {
    await prisma.user.update({ where: { id: vId }, data: { role: 'viewer' } });
    const readSources = await j('GET', '/admin/sources', undefined, vToken);
    ok('ACL: viewer can read sources', readSources.status === 200, httpFailure('HTTP 200', readSources));
    const runTry = await j('POST', '/admin/sources/tehranmusic/run', {}, vToken);
    ok('ACL: viewer cannot run a source', runTry.status === 403, httpFailure('HTTP 403', runTry));
    const writeCfg = await j('POST', '/admin/config/registrationEnabled', { value: true }, vToken);
    ok('ACL: viewer cannot write config', writeCfg.status === 403, httpFailure('HTTP 403', writeCfg));
    const readHooks = await j('GET', '/admin/webhooks', undefined, vToken);
    ok('ACL: viewer can list webhooks (read)', readHooks.status === 200, httpFailure('HTTP 200', readHooks));
    const acl = await j('GET', '/admin/acl', undefined, vToken);
    ok(
      'ACL: matrix endpoint reflects the role',
      acl.status === 200 && acl.data?.role === 'viewer' && !!acl.data?.mine?.sources && acl.data?.mine?.audit?.includes('read'),
      httpFailure('HTTP 200 with role=viewer, mine.sources and mine.audit containing "read"', acl),
    );
    await prisma.user.deleteMany({ where: { id: vId } });
  }
}

// 4. config flag toggle
{
  originalRegistration = await prisma.config.findUnique({ where: { key: 'registrationEnabled' } });
  const set = await j('POST', '/admin/config/registrationEnabled', { value: false }, token);
  ok('set registrationEnabled=false', set.status === 200, httpFailure('HTTP 200', set));
  const blocked = await j('POST', '/auth/register', { email: `x-${Date.now()}@example.com`, password: 'Password123', displayName: 'X' });
  ok('register blocked when flag off', blocked.status === 403, httpFailure('HTTP 403', blocked));
  await j('POST', '/admin/config/registrationEnabled', { value: true }, token);
}

// 5. webhook delivery + signature (via /test)
whId = null;
if (receivers.allowed) {
  const srvA = await listen(4599);
  const wh = await j('POST', '/admin/webhooks', { url: 'http://localhost:4599/hook', secret: 's3cret' }, token);
  ok('create webhook', wh.status === 200 && !!wh.data?.webhook?.id, httpFailure('HTTP 200 with webhook.id', wh));
  whId = wh.data?.webhook?.id ?? null;
  const tst = await j('POST', `/admin/webhooks/${whId}/test`, {}, token);
  await new Promise((r) => setTimeout(r, 400));
  const ping = inbox().find((x) => x.event === 'ping');
  ok(
    'webhook delivered + HMAC signed',
    tst.status === 200 && !!ping && typeof ping.sig === 'string' && ping.sig.length === 64,
    `expected HTTP 200 from /test and a "ping" delivery with a 64-char x-kanzhe-signature; got HTTP ${tst.status} inbox=${preview(inbox())}`,
  );
  srvA.close();
} else {
  skip('webhook delivery + HMAC signature', `the SSRF guard rejects loopback receivers (${receivers.reason}).`);
}

// 6. download task auto-fulfil + retry
const sample = await prisma.track.findFirst();
taskId = null;
if (sample) {
  const task = await prisma.downloadTask.create({ data: { title: sample.title, artist: sample.artistName, kind: 'track', source: 'SMOKE', externalId: `smoke-${Date.now()}` } });
  taskId = task.id;
  const f = await j('POST', '/admin/downloads/fulfil', {}, token);
  const after = await prisma.downloadTask.findUnique({ where: { id: task.id } });
  ok(
    'auto-fulfil closes matching task',
    f.status === 200 && after?.status === 'DONE' && after?.trackId === sample.id,
    `expected HTTP 200 and task status=DONE with trackId=${sample.id}; got HTTP ${f.status} status=${String(after?.status)} trackId=${String(after?.trackId)}`,
  );
  const r = await j('POST', `/admin/downloads/${task.id}/retry`, {}, token);
  ok(
    'retry increments attempts + sets backoff',
    r.status === 200 && r.data?.task?.attempts === 1 && !!r.data?.task?.nextAttemptAt,
    httpFailure('HTTP 200 with task.attempts=1 and task.nextAttemptAt set', r),
  );
} else {
  skip('download auto-fulfil + retry', 'the catalogue is empty, so there is no track to match against.');
}

// 6b. webhook dead-letter queue: a dead endpoint logs FAILED and is retryable
failHookId = null;
if (!receivers.allowed) {
  skip('webhook dead-letter queue (DLQ)', `the dead endpoint would have to be a loopback URL, which the SSRF guard rejects (${receivers.reason}).`);
} else if (!sample) {
  skip('webhook dead-letter queue (DLQ)', 'the catalogue is empty, so no download.fulfilled event can be produced.');
} else {
  const fh = await j('POST', '/admin/webhooks', { url: 'http://localhost:4698/dead', events: ['download.fulfilled'] }, token);
  failHookId = fh.data?.webhook?.id ?? null;
  ok('create dead webhook', fh.status === 200 && !!failHookId, httpFailure('HTTP 200 with webhook.id', fh));
  const t2 = await prisma.downloadTask.create({ data: { title: sample.title, artist: sample.artistName, kind: 'track', source: 'SMOKE', externalId: `smoke-dlq-${Date.now()}` } });
  await j('POST', '/admin/downloads/fulfil', {}, token);
  await new Promise((r) => setTimeout(r, 300));
  const dead = await j('GET', '/admin/webhooks/deliveries/dead', undefined, token);
  const mine = (dead.data?.deliveries ?? []).find((d: any) => d.webhook?.url === 'http://localhost:4698/dead');
  ok(
    'dead endpoint logged as FAILED delivery (DLQ)',
    dead.status === 200 && !!mine && mine.status === 'FAILED' && mine.attempts >= 1 && !!mine.nextAttemptAt,
    httpFailure('HTTP 200 with a FAILED delivery for the dead hook (attempts >= 1, nextAttemptAt set)', dead, `match=${preview(mine)}`),
  );
  const retry = mine ? await j('POST', `/admin/webhooks/deliveries/${mine.id}/retry`, {}, token) : { status: 0, data: null };
  ok(
    'manual delivery retry re-attempts + records status',
    retry.status === 200 && retry.data?.ok === false && typeof retry.data?.status === 'number',
    httpFailure('HTTP 200 with {ok:false,status:number} (the target is still dead)', retry),
  );
  const hist = await j('GET', `/admin/webhooks/${failHookId}/deliveries`, undefined, token);
  ok(
    'per-hook delivery history',
    hist.status === 200 && (hist.data?.deliveries ?? []).length >= 1,
    httpFailure('HTTP 200 with at least one delivery', hist),
  );
  await prisma.downloadTask.deleteMany({ where: { id: t2.id } });
}

// 7. personal wrapped
if (sample) {
  for (let i = 0; i < 3; i++) await j('POST', `/tracks/${sample.id}/plays`, {}, token);
  const w = await j('GET', `/me/wrapped?year=${year}`, undefined, token);
  ok(
    'wrapped aggregates real plays',
    w.status === 200 && w.data?.totals?.plays >= 3 && w.data?.topTracks?.length >= 1,
    httpFailure('HTTP 200 with totals.plays >= 3 and topTracks[0]', w),
  );
  const anon = await j('GET', `/me/wrapped`, undefined, null);
  ok('wrapped requires auth', anon.status === 401, httpFailure('HTTP 401', anon));
} else {
  skip('personal wrapped', 'the catalogue is empty, so no play can be recorded.');
}

// 7b. audit log captured the admin mutations above, and exports as CSV
{
  const au = await j('GET', '/admin/audit?limit=100', undefined, token);
  const acts = (au.data?.entries ?? []).map((e: any) => e.action);
  ok(
    'audit log records admin actions',
    au.status === 200 && acts.includes('apikey.create') && acts.includes('config.set') && acts.includes('download.fulfil'),
    httpFailure('apikey.create + config.set + download.fulfil in the audit entries', au),
  );
  const res = await fetch(`${API}/admin/audit/export?limit=5`, { headers: { authorization: 'Bearer ' + token } });
  const text = await res.text();
  ok(
    'audit CSV export',
    res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/csv') && text.includes('"action"') && text.includes('"actorEmail"'),
    `expected HTTP 200 + text/csv with "action" and "actorEmail" headers; got HTTP ${res.status} content-type=${String(res.headers.get('content-type'))} body=${preview(text)}`,
  );
}

// 7b2. audit retention policy: read window, set it, purge now
{
  const before = await j('GET', '/admin/audit/retention', undefined, token);
  ok(
    'audit retention readable',
    before.status === 200 && typeof before.data?.days === 'number',
    httpFailure('HTTP 200 with numeric days', before),
  );
  originalRetention = await prisma.config.findUnique({ where: { key: 'auditRetentionDays' } });
  const set = await j('POST', '/admin/audit/retention', { days: 30 }, token);
  ok('audit retention settable', set.status === 200 && set.data?.days === 30, httpFailure('HTTP 200 with days=30', set));
  if (allowAuditPurge) {
    const purged = await j('POST', '/admin/audit/purge', {}, token);
    ok(
      'audit purge runs under the window',
      purged.status === 200 && typeof purged.data?.purged === 'number',
      httpFailure('HTTP 200 with numeric purged', purged),
    );
  } else {
    skip('audit purge (irreversible)', `set ${PURGE_OPT_IN}=1 to delete old audit rows on a live instance.`);
  }
  // Restore the operator's value exactly — `0` was only a placeholder default.
  if (originalRetention) {
    await j('POST', '/admin/audit/retention', { days: Number(originalRetention.value) }, token);
  } else {
    await prisma.config.deleteMany({ where: { key: 'auditRetentionDays' } });
  }
}

// 7c. backups: create → list → download, then clean up the file
{
  const made = await j('POST', '/admin/backups', {}, token);
  ok(
    'backup create returns a file + counts',
    made.status === 200 && !!made.data?.file && typeof made.data?.counts?.users === 'number',
    httpFailure('HTTP 200 with file and counts.users', made),
  );
  const listed = await j('GET', '/admin/backups', undefined, token);
  ok(
    'backup list contains the new file',
    listed.status === 200 && (listed.data?.backups ?? []).some((b: any) => b.name === made.data?.file),
    httpFailure(`HTTP 200 with an entry named ${String(made.data?.file)}`, listed),
  );
  const dl = await fetch(`${API}/admin/backups/${made.data?.file}`, { headers: { authorization: 'Bearer ' + token } });
  // An encrypted deployment returns an opaque body; unwrap it with the same key
  // the server used, otherwise the format cannot be inspected at all.
  const body = await dl.text();
  let dump: any = null;
  try {
    dump = JSON.parse(body);
  } catch {
    const key = backupKey();
    if (key) {
      try { dump = JSON.parse(decryptBackup(body, key)); } catch { dump = null; }
    }
  }
  // The version is read from the dump, never assumed: it is the backup format's
  // own contract and moves independently of this script.
  const version = dump?.version;
  ok(
    'backup download is a restorable dump',
    dl.status === 200 && Number.isInteger(version) && version >= 1
      && Array.isArray(dump?.data?.users) && Array.isArray(dump?.data?.tracks),
    `expected HTTP 200 + JSON {version: integer >= 1, data.users[], data.tracks[]}; got HTTP ${dl.status} `
      + `version=${preview(version)} encrypted=${String(Boolean(made.data?.encrypted))} body=${preview(body)}`,
  );
  if (Number.isInteger(version)) console.log('        backup format version:', version);
  for (const dir of [path.join(process.cwd(), 'backups'), path.join(process.cwd(), 'apps/api/backups')]) {
    fs.rmSync(path.join(dir, String(made.data?.file)), { force: true });
  }
}

// 7d. scheduled jobs: create → list → run now → toggle → delete
{
  const made = await j('POST', '/admin/jobs', { name: `smoke-job-${Date.now()}`, type: 'source.run', payload: { key: 'tehranmusic', limit: 1 }, intervalMinutes: 1440 }, token);
  const jobId: string | null = made.data?.job?.id ?? null;
  ok(
    'scheduled job create',
    made.status === 200 && !!jobId && made.data?.job?.type === 'source.run' && !!made.data?.job?.nextRunAt,
    httpFailure('HTTP 200 with job.id, type=source.run and nextRunAt', made),
  );
  const listed = await j('GET', '/admin/jobs', undefined, token);
  ok('scheduled job list', listed.status === 200, httpFailure('HTTP 200', listed));
  if (jobId) {
    const ran = await j('POST', `/admin/jobs/${jobId}/run`, {}, token);
    ok(
      'scheduled job run-now records a result',
      ran.status === 200 && !!ran.data?.job?.lastRunAt && ['OK', 'FAILED'].includes(ran.data?.outcome?.status),
      httpFailure('HTTP 200 with job.lastRunAt and outcome.status in [OK, FAILED]', ran),
    );
    const off = await j('POST', `/admin/jobs/${jobId}/toggle`, { enabled: false }, token);
    ok('scheduled job toggle', off.status === 200 && off.data?.job?.enabled === false, httpFailure('HTTP 200 with job.enabled=false', off));
    const del = await j('DELETE', `/admin/jobs/${jobId}`, undefined, token);
    ok('scheduled job delete', del.status === 200, httpFailure('HTTP 200', del));
  }
}

// 7e. auto-curated playlists: generate → public discover
{
  const gen = await j('POST', '/admin/playlists/generate', {}, token);
  ok(
    'auto playlists generate returns a summary',
    gen.status === 200 && Array.isArray(gen.data?.generated),
    httpFailure('HTTP 200 with generated[]', gen),
  );
  const disc = await j('GET', '/playlists/discover', undefined, null);
  ok(
    'public curated playlists discoverable',
    disc.status === 200 && Array.isArray(disc.data?.playlists),
    httpFailure('HTTP 200 with playlists[]', disc),
  );
}

// 7f. playlist porting: paste a list, fuzzy-match known lines, keep unknowns verbatim
if (sample) {
  const imp = await j('POST', '/playlists/import', {
    title: `smoke-import-${Date.now()}`,
    text: `# my list\n1. ${sample.artistName} - ${sample.title}\nZZZ Unknown Song XYZ - Nobody Here`,
  }, token);
  ok(
    'playlist import matches known lines',
    imp.status === 200 && (imp.data?.matched ?? []).length >= 1 && (imp.data?.unmatched ?? []).length >= 1,
    httpFailure('HTTP 200 with >= 1 matched and >= 1 unmatched line', imp, `matched=${imp.data?.matched?.length} unmatched=${imp.data?.unmatched?.length}`),
  );
  const pid = imp.data?.playlist?.id;
  if (pid) await prisma.playlist.delete({ where: { id: pid } }).catch(() => {});
} else {
  skip('playlist import', 'the catalogue is empty, so no line can be matched.');
}

// 7g. duplicate detection (approval queue) + merge
{
  const stamp = Date.now();
  const t1 = await prisma.track.create({ data: { slug: `smoke-dup-1-${stamp}`, title: 'SmokeDupSong', artistName: 'SmokeDupArtist', streamUrl: 'https://example.invalid/x.mp3', source: 'SMOKE' } });
  const t2 = await prisma.track.create({ data: { slug: `smoke-dup-2-${stamp}`, title: 'SmokeDup Song', artistName: 'Smoke Dup Artist', streamUrl: 'https://example.invalid/x.mp3', source: 'SMOKE' } });
  const dups = await j('GET', '/admin/duplicates', undefined, token);
  const cluster = (dups.data?.clusters ?? []).find((c: any) => c.tracks.some((t: any) => t.id === t1.id) && c.tracks.some((t: any) => t.id === t2.id));
  ok(
    'duplicate clusters detected (approval queue)',
    dups.status === 200 && !!cluster,
    httpFailure(`HTTP 200 with a cluster holding both ${t1.id} and ${t2.id}`, dups, `clusters=${dups.data?.clusters?.length}`),
  );
  const mg = await j('POST', '/admin/duplicates/merge', { keepId: t1.id, mergeIds: [t2.id] }, token);
  ok(
    'duplicate merge re-points + deletes',
    mg.status === 200 && mg.data?.merged === 1 && mg.data?.keep?.id === t1.id,
    httpFailure(`HTTP 200 with merged=1 and keep.id=${t1.id}`, mg),
  );
  await prisma.track.deleteMany({ where: { id: { in: [t1.id, t2.id] } } });
}

// 7h. quality ladder: probe-gated variant add, public list, promote
if (!receivers.allowed) {
  skip('quality ladder (probe-gated variants)', `both the good and the dead probe targets would be loopback URLs, which the SSRF guard rejects (${receivers.reason}).`);
} else {
  const audio = await listen(4601); // 200 without an html/json content-type → probes as audio
  const t = await prisma.track.create({ data: { slug: `smoke-var-${Date.now()}`, title: 'SmokeVariantSong', artistName: 'SmokeVariantArtist', streamUrl: 'http://localhost:4601/orig.mp3', source: 'SMOKE', qualityBitrate: 128 } });
  const v1 = await j('POST', `/admin/tracks/${t.id}/variants`, { url: 'http://localhost:4601/hi.mp3', bitrate: 320 }, token);
  ok(
    'quality variant added (probe-gated)',
    v1.status === 200 && (v1.data?.variants ?? []).length === 1,
    httpFailure('HTTP 200 with exactly one variant', v1),
  );
  const bad = await j('POST', `/admin/tracks/${t.id}/variants`, { url: 'http://localhost:4698/dead-x.mp3', bitrate: 320 }, token);
  ok('dead variant rejected by the probe', bad.status === 422, httpFailure('HTTP 422', bad));
  const list = await j('GET', `/tracks/${t.id}/variants`, undefined, null);
  ok(
    'public variants list includes the default tier',
    list.status === 200 && (list.data?.variants ?? []).some((v: any) => v.isDefault),
    httpFailure('HTTP 200 with a variant flagged isDefault', list),
  );
  const added = (v1.data?.variants ?? [])[0];
  const pr = added ? await j('POST', `/admin/tracks/${t.id}/variants/${added.id}/promote`, {}, token) : { status: 0, data: null };
  ok(
    'variant promote makes it the default stream',
    pr.status === 200 && pr.data?.track?.streamUrl === added?.url && pr.data?.track?.qualityBitrate === 320,
    httpFailure(`HTTP 200 with track.streamUrl=${String(added?.url)} and qualityBitrate=320`, pr),
  );
  audio.close();
  await prisma.track.delete({ where: { id: t.id } }).catch(() => {});
}

// 7i. family profiles: lazy default, add, per-profile likes/history, guards
if (sample) {
  const list0 = await j('GET', '/profiles', undefined, token);
  ok(
    'profiles: default created lazily',
    list0.status === 200 && list0.data?.profiles?.length === 1 && list0.data.profiles[0].isDefault,
    httpFailure('HTTP 200 with exactly one profile flagged isDefault', list0),
  );
  const defId = list0.data?.profiles?.[0]?.id;
  const made = await j('POST', '/profiles', { name: 'SmokeKid' }, token);
  ok('profiles: create', made.status === 200 && made.data?.profile?.name === 'SmokeKid', httpFailure('HTTP 200 with profile.name=SmokeKid', made));
  const kidId = made.data?.profile?.id;
  const dup = await j('POST', '/profiles', { name: 'SmokeKid' }, token);
  ok('profiles: duplicate name rejected', dup.status === 409, httpFailure('HTTP 409', dup));
  const liked = await j('PUT', `/profiles/${kidId}/likes/${sample.id}`, undefined, token);
  ok('profiles: like recorded', liked.status === 200, httpFailure('HTTP 200', liked));
  const plikes = await j('GET', `/profiles/${kidId}/likes`, undefined, token);
  ok(
    'profiles: like listed',
    plikes.status === 200 && (plikes.data?.tracks ?? []).some((x: any) => x.id === sample.id),
    httpFailure(`HTTP 200 with ${sample.id} in tracks[]`, plikes),
  );
  await j('POST', `/tracks/${sample.id}/plays`, { profileId: kidId }, token);
  const hist = await j('GET', `/profiles/${kidId}/history`, undefined, token);
  ok(
    'profiles: play attributed + listed',
    hist.status === 200 && (hist.data?.tracks ?? []).some((x: any) => x.id === sample.id),
    httpFailure(`HTTP 200 with ${sample.id} in tracks[]`, hist),
  );
  const swap = await j('POST', `/profiles/${kidId}/default`, undefined, token);
  ok('profiles: default swap', swap.status === 200, httpFailure('HTTP 200', swap));
  const refused = await j('DELETE', `/profiles/${kidId}`, undefined, token);
  ok('profiles: deleting the default is refused', refused.status === 409, httpFailure('HTTP 409', refused));
  const removed = await j('DELETE', `/profiles/${defId}`, undefined, token);
  ok('profiles: delete a non-default', removed.status === 200, httpFailure('HTTP 200', removed));
  const anon = await j('GET', '/profiles', undefined, null);
  ok('profiles: anonymous is 401', anon.status === 401, httpFailure('HTTP 401', anon));
} else {
  skip('family profiles', 'the catalogue is empty, so no like/history can be attributed.');
}

// 8. real ingest run → ledger (+ webhook dispatch when a receiver is usable)
await prisma.sourceConfig.upsert({ where: { key: 'tehranmusic' }, update: { enabled: true }, create: { key: 'tehranmusic', enabled: true } });
try {
  const run = await runSource('tehranmusic', 1);
  ok('runSource returns a ledger id', !!run.ledgerId, `expected a ledgerId; got ${preview(run)}`);
} catch (err) {
  ok('runSource returns a ledger id', false, `runSource threw: ${message(err)} (the source needs outbound network access)`);
}
if (receivers.allowed) {
  const srvB = await listen(4600);
  const hook2 = await prisma.webhook.create({ data: { url: 'http://localhost:4600/hook', events: ['ingest.completed', 'download.fulfilled'] } });
  // dispatch is intentionally fire-and-forget, so poll rather than assume a fixed delay.
  let gotIngest = inbox().some((x) => x.event === 'ingest.completed');
  for (let i = 0; i < 20 && !gotIngest; i++) {
    await new Promise((r) => setTimeout(r, 250));
    gotIngest = inbox().some((x) => x.event === 'ingest.completed');
  }
  ok(
    'ingest.completed dispatched',
    gotIngest,
    `expected an ingest.completed delivery within 5s; inbox=${preview(inbox())}`,
  );
  srvB.close();
  await prisma.webhook.deleteMany({ where: { id: hook2.id } });
} else {
  skip('ingest.completed webhook dispatch', `the receiver would be a loopback URL, which the SSRF guard rejects (${receivers.reason}).`);
}

} catch (err) {
  if (err instanceof SmokeAbort) {
    console.error(`\nABORT: ${err.message}`);
    abortCode = err.code;
  } else {
    console.error('\nLIVE SMOKE aborted by an unexpected error:', message(err));
    abortCode = 1;
  }
} finally {
  await cleanup();
}

console.log(`\nLIVE SMOKE: ${pass} passed, ${fail} failed, ${skipped} skipped\n`);
process.exit(abortCode || (fail ? 1 : 0));
