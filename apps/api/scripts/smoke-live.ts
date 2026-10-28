/**
 * Live smoke test — exercises the surfaces that need a real API + database:
 *
 *   npx tsx scripts/smoke-live.ts            # API at http://localhost:4001
 *   SMOKE_API=http://localhost:4010/api/v1 npx tsx scripts/smoke-live.ts
 *
 * It creates a throwaway user/keys/hooks, runs the checks, and removes
 * everything it made. Not part of `npm test` (that suite is offline); run it
 * after `prisma migrate deploy` to confirm a deployment end-to-end.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { runSource } from '../src/sourcer';

const API = process.env.SMOKE_API ?? 'http://localhost:4001/api/v1';
const prisma = new PrismaClient();
let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log('  OK  ', name); }
  else { fail++; console.log('  FAIL', name, extra); }
};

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
      try { (globalThis as any).__inbox.push({ event: JSON.parse(b).event, sig: req.headers['x-jamio-signature'] as string }); } catch { /* */ }
      res.writeHead(200); res.end('ok');
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

const email = `smoke-${Date.now()}@example.com`;
const year = new Date().getFullYear();
const inbox = () => (globalThis as any).__inbox as Array<{ event?: string; sig?: string }>;

console.log('\n== live smoke ==');

// 1. public config
{
  const { status, data } = await j('GET', '/config');
  ok('GET /config public flags', status === 200 && typeof data?.flags?.registrationEnabled === 'boolean');
}

// 2. register + promote
const reg = await j('POST', '/auth/register', { email, password: 'Password123', displayName: 'Smoke Test' });
ok('register returns token', reg.status === 200 && !!reg.data?.token, JSON.stringify(reg.data));
const userId: string = reg.data?.user?.id;
const token: string = reg.data?.token;
await prisma.user.update({ where: { id: userId }, data: { role: 'superadmin' } });
ok('me is superadmin', (await j('GET', '/auth/me', undefined, token)).data?.user?.role === 'superadmin');

// 3. API keys
const ck = await j('POST', '/admin/api-keys', { name: 'smoke-bot', scopes: ['read'] }, token);
ok('create api key returns plaintext once', ck.status === 200 && typeof ck.data?.apiKey === 'string' && ck.data.apiKey.startsWith('jamk_'), JSON.stringify(ck.data));
const rawKey: string = ck.data?.apiKey;
const keyId: string = ck.data?.key?.id;
ok('x-api-key auth works (role bot)', (await j('GET', '/auth/me', undefined, null, { 'x-api-key': rawKey })).data?.user?.role === 'bot');
ok('bot key cannot reach admin route', (await j('GET', '/admin/users', undefined, null, { 'x-api-key': rawKey })).status === 403);
const list = await j('GET', '/admin/api-keys', undefined, token);
ok('api key list hides hash', list.status === 200 && list.data.keys.every((k: any) => k.keyHash === undefined));

// 3b. per-module ACL: a viewer can read but not write
{
  const v = await j('POST', '/auth/register', { email: `viewer-${Date.now()}@example.com`, password: 'Password123', displayName: 'Viewer' });
  const vToken: string = v.data?.token;
  const vId: string = v.data?.user?.id;
  await prisma.user.update({ where: { id: vId }, data: { role: 'viewer' } });
  ok('ACL: viewer can read sources', (await j('GET', '/admin/sources', undefined, vToken)).status === 200);
  ok('ACL: viewer cannot run a source', (await j('POST', '/admin/sources/tehranmusic/run', {}, vToken)).status === 403);
  ok('ACL: viewer cannot write config', (await j('POST', '/admin/config/registrationEnabled', { value: true }, vToken)).status === 403);
  ok('ACL: viewer can list webhooks (read)', (await j('GET', '/admin/webhooks', undefined, vToken)).status === 200);
  const acl = await j('GET', '/admin/acl', undefined, vToken);
  ok('ACL: matrix endpoint reflects the role', acl.status === 200 && acl.data?.role === 'viewer' && !!acl.data?.mine?.sources && acl.data?.mine?.audit?.includes('read'));
  await prisma.user.deleteMany({ where: { id: vId } });
}

// 4. config flag toggle
ok('set registrationEnabled=false', (await j('POST', '/admin/config/registrationEnabled', { value: false }, token)).status === 200);
ok('register blocked when flag off', (await j('POST', '/auth/register', { email: `x-${Date.now()}@example.com`, password: 'Password123', displayName: 'X' })).status === 403);
await j('POST', '/admin/config/registrationEnabled', { value: true }, token);

// 5. webhook delivery + signature (via /test)
const srvA = await listen(4599);
const wh = await j('POST', '/admin/webhooks', { url: 'http://localhost:4599/hook', secret: 's3cret' }, token);
ok('create webhook', wh.status === 200 && !!wh.data?.webhook?.id, JSON.stringify(wh.data));
const whId: string = wh.data?.webhook?.id;
const tst = await j('POST', `/admin/webhooks/${whId}/test`, {}, token);
await new Promise((r) => setTimeout(r, 400));
const ping = inbox().find((x) => x.event === 'ping');
ok('webhook delivered + HMAC signed', tst.status === 200 && !!ping && typeof ping.sig === 'string' && ping.sig.length === 64);

// 6. download task auto-fulfil + retry
const sample = await prisma.track.findFirst();
let taskId: string | null = null;
if (sample) {
  const task = await prisma.downloadTask.create({ data: { title: sample.title, artist: sample.artistName, kind: 'track', source: 'SMOKE', externalId: `smoke-${Date.now()}` } });
  taskId = task.id;
  const f = await j('POST', '/admin/downloads/fulfil', {}, token);
  const after = await prisma.downloadTask.findUnique({ where: { id: task.id } });
  ok('auto-fulfil closes matching task', f.status === 200 && after?.status === 'DONE' && after?.trackId === sample.id);
  const r = await j('POST', `/admin/downloads/${task.id}/retry`, {}, token);
  ok('retry increments attempts + sets backoff', r.status === 200 && r.data?.task?.attempts === 1 && !!r.data?.task?.nextAttemptAt);
}

// 6b. webhook dead-letter queue: a dead endpoint logs FAILED and is retryable
let failHookId: string | null = null;
if (sample) {
  const fh = await j('POST', '/admin/webhooks', { url: 'http://localhost:4698/dead', events: ['download.fulfilled'] }, token);
  failHookId = fh.data?.webhook?.id;
  const t2 = await prisma.downloadTask.create({ data: { title: sample.title, artist: sample.artistName, kind: 'track', source: 'SMOKE', externalId: `smoke-dlq-${Date.now()}` } });
  await j('POST', '/admin/downloads/fulfil', {}, token);
  await new Promise((r) => setTimeout(r, 300));
  const dead = await j('GET', '/admin/webhooks/deliveries/dead', undefined, token);
  const mine = (dead.data?.deliveries ?? []).find((d: any) => d.webhook?.url === 'http://localhost:4698/dead');
  ok('dead endpoint logged as FAILED delivery (DLQ)', dead.status === 200 && !!mine && mine.status === 'FAILED' && mine.attempts >= 1 && !!mine.nextAttemptAt, JSON.stringify(mine));
  const retry = await j('POST', `/admin/webhooks/deliveries/${mine?.id}/retry`, {}, token);
  ok('manual delivery retry re-attempts + records status', retry.status === 200 && retry.data?.ok === false && typeof retry.data?.status === 'number', JSON.stringify(retry.data));
  const hist = await j('GET', `/admin/webhooks/${failHookId}/deliveries`, undefined, token);
  ok('per-hook delivery history', hist.status === 200 && (hist.data?.deliveries ?? []).length >= 1);
  await prisma.downloadTask.deleteMany({ where: { id: t2.id } });
}

// 7. personal wrapped
if (sample) {
  for (let i = 0; i < 3; i++) await j('POST', `/tracks/${sample.id}/plays`, {}, token);
  const w = await j('GET', `/me/wrapped?year=${year}`, undefined, token);
  ok('wrapped aggregates real plays', w.status === 200 && w.data?.totals?.plays >= 3 && w.data?.topTracks?.length >= 1);
  ok('wrapped requires auth', (await j('GET', `/me/wrapped`, undefined, null)).status === 401);
}
srvA.close();

// 7b. audit log captured the admin mutations above, and exports as CSV
{
  const au = await j('GET', '/admin/audit?limit=100', undefined, token);
  const acts = (au.data?.entries ?? []).map((e: any) => e.action);
  ok('audit log records admin actions', au.status === 200 && acts.includes('apikey.create') && acts.includes('config.set') && acts.includes('download.fulfil'), JSON.stringify(acts));
  const res = await fetch(`${API}/admin/audit/export?limit=5`, { headers: { authorization: 'Bearer ' + token } });
  const text = await res.text();
  ok('audit CSV export', res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/csv') && text.includes('"action"') && text.includes('"actorEmail"'));
}

// 7b2. audit retention policy: read window, set it, purge now
{
  const before = await j('GET', '/admin/audit/retention', undefined, token);
  ok('audit retention readable', before.status === 200 && typeof before.data?.days === 'number', JSON.stringify(before.data));
  const set = await j('POST', '/admin/audit/retention', { days: 30 }, token);
  ok('audit retention settable', set.status === 200 && set.data?.days === 30);
  const purged = await j('POST', '/admin/audit/purge', {}, token);
  ok('audit purge runs under the window', purged.status === 200 && typeof purged.data?.purged === 'number');
  await j('POST', '/admin/audit/retention', { days: 0 }, token); // keep forever again
}

// 7c. backups: create → list → download (superadmin), then clean up the file
{
  const made = await j('POST', '/admin/backups', {}, token);
  ok('backup create returns a file + counts', made.status === 200 && !!made.data?.file && typeof made.data?.counts?.users === 'number', JSON.stringify(made.data));
  const listed = await j('GET', '/admin/backups', undefined, token);
  ok('backup list contains the new file', listed.status === 200 && (listed.data?.backups ?? []).some((b: any) => b.name === made.data?.file));
  const dl = await fetch(`${API}/admin/backups/${made.data?.file}`, { headers: { authorization: 'Bearer ' + token } });
  const dump = await dl.json().catch(() => ({}));
  ok('backup download is a restorable dump', dl.status === 200 && dump?.version === 1 && Array.isArray(dump?.data?.users) && Array.isArray(dump?.data?.tracks));
  fs.rmSync(path.join(process.cwd(), 'backups', String(made.data?.file)), { force: true });
}

// 7d. scheduled jobs: create → list → run now → toggle → delete
let jobId: string | null = null;
{
  const made = await j('POST', '/admin/jobs', { name: `smoke-job-${Date.now()}`, type: 'source.run', payload: { key: 'tehranmusic', limit: 1 }, intervalMinutes: 1440 }, token);
  jobId = made.data?.job?.id;
  ok('scheduled job create', made.status === 200 && !!jobId && made.data?.job?.type === 'source.run' && !!made.data?.job?.nextRunAt, JSON.stringify(made.data));
  ok('scheduled job list', (await j('GET', '/admin/jobs', undefined, token)).status === 200);
  const ran = await j('POST', `/admin/jobs/${jobId}/run`, {}, token);
  ok('scheduled job run-now records a result', ran.status === 200 && !!ran.data?.job?.lastRunAt && ['OK', 'FAILED'].includes(ran.data?.outcome?.status), JSON.stringify(ran.data?.outcome));
  const off = await j('POST', `/admin/jobs/${jobId}/toggle`, { enabled: false }, token);
  ok('scheduled job toggle', off.status === 200 && off.data?.job?.enabled === false);
  const del = await j('DELETE', `/admin/jobs/${jobId}`, undefined, token);
  ok('scheduled job delete', del.status === 200);
  jobId = null;
}

// 7e. auto-curated playlists: generate → public discover
{
  const gen = await j('POST', '/admin/playlists/generate', {}, token);
  ok('auto playlists generate returns a summary', gen.status === 200 && Array.isArray(gen.data?.generated), JSON.stringify(gen.data));
  const disc = await j('GET', '/playlists/discover', undefined, null);
  ok('public curated playlists discoverable', disc.status === 200 && Array.isArray(disc.data?.playlists));
}

// 7f. playlist porting: paste a list, fuzzy-match known lines, keep unknowns verbatim
if (sample) {
  const imp = await j('POST', '/playlists/import', {
    title: `smoke-import-${Date.now()}`,
    text: `# my list\n1. ${sample.artistName} - ${sample.title}\nZZZ Unknown Song XYZ - Nobody Here`,
  }, token);
  ok('playlist import matches known lines', imp.status === 200 && (imp.data?.matched ?? []).length >= 1 && (imp.data?.unmatched ?? []).length >= 1, JSON.stringify({ m: imp.data?.matched?.length, u: imp.data?.unmatched?.length }));
  const pid = imp.data?.playlist?.id;
  if (pid) await prisma.playlist.delete({ where: { id: pid } }).catch(() => {});
}

// 7g. duplicate detection (approval queue) + merge
{
  const stamp = Date.now();
  const t1 = await prisma.track.create({ data: { slug: `smoke-dup-1-${stamp}`, title: 'SmokeDupSong', artistName: 'SmokeDupArtist', streamUrl: 'https://example.invalid/x.mp3', source: 'SMOKE' } });
  const t2 = await prisma.track.create({ data: { slug: `smoke-dup-2-${stamp}`, title: 'SmokeDup Song', artistName: 'Smoke Dup Artist', streamUrl: 'https://example.invalid/x.mp3', source: 'SMOKE' } });
  const dups = await j('GET', '/admin/duplicates', undefined, token);
  const cluster = (dups.data?.clusters ?? []).find((c: any) => c.tracks.some((t: any) => t.id === t1.id) && c.tracks.some((t: any) => t.id === t2.id));
  ok('duplicate clusters detected (approval queue)', dups.status === 200 && !!cluster, JSON.stringify({ clusters: dups.data?.clusters?.length }));
  const mg = await j('POST', '/admin/duplicates/merge', { keepId: t1.id, mergeIds: [t2.id] }, token);
  ok('duplicate merge re-points + deletes', mg.status === 200 && mg.data?.merged === 1 && mg.data?.keep?.id === t1.id, JSON.stringify(mg.data));
  await prisma.track.deleteMany({ where: { id: { in: [t1.id, t2.id] } } });
}

// 7h. quality ladder: probe-gated variant add, public list, promote
{
  const audio = await listen(4601); // 200 without an html/json content-type → probes as audio
  const t = await prisma.track.create({ data: { slug: `smoke-var-${Date.now()}`, title: 'SmokeVariantSong', artistName: 'SmokeVariantArtist', streamUrl: 'http://localhost:4601/orig.mp3', source: 'SMOKE', qualityBitrate: 128 } });
  const v1 = await j('POST', `/admin/tracks/${t.id}/variants`, { url: 'http://localhost:4601/hi.mp3', bitrate: 320 }, token);
  ok('quality variant added (probe-gated)', v1.status === 200 && (v1.data?.variants ?? []).length === 1, JSON.stringify(v1.data));
  const bad = await j('POST', `/admin/tracks/${t.id}/variants`, { url: 'http://localhost:4698/dead-x.mp3', bitrate: 320 }, token);
  ok('dead variant rejected by the probe', bad.status === 422);
  const list = await j('GET', `/tracks/${t.id}/variants`, undefined, null);
  ok('public variants list includes the default tier', list.status === 200 && (list.data?.variants ?? []).some((v: any) => v.isDefault));
  const added = (v1.data?.variants ?? [])[0];
  const pr = added ? await j('POST', `/admin/tracks/${t.id}/variants/${added.id}/promote`, {}, token) : { status: 0, data: null };
  ok('variant promote makes it the default stream', pr.status === 200 && pr.data?.track?.streamUrl === added?.url && pr.data?.track?.qualityBitrate === 320);
  audio.close();
  await prisma.track.delete({ where: { id: t.id } }).catch(() => {});
}

// 7i. family profiles: lazy default, add, per-profile likes/history, guards
if (sample) {
  const list0 = await j('GET', '/profiles', undefined, token);
  ok('profiles: default created lazily', list0.status === 200 && list0.data?.profiles?.length === 1 && list0.data.profiles[0].isDefault);
  const defId = list0.data?.profiles?.[0]?.id;
  const made = await j('POST', '/profiles', { name: 'SmokeKid' }, token);
  ok('profiles: create', made.status === 200 && made.data?.profile?.name === 'SmokeKid', JSON.stringify(made.data));
  const kidId = made.data?.profile?.id;
  ok('profiles: duplicate name rejected', (await j('POST', '/profiles', { name: 'SmokeKid' }, token)).status === 409);
  ok('profiles: like recorded', (await j('PUT', `/profiles/${kidId}/likes/${sample.id}`, undefined, token)).status === 200);
  const plikes = await j('GET', `/profiles/${kidId}/likes`, undefined, token);
  ok('profiles: like listed', plikes.status === 200 && (plikes.data?.tracks ?? []).some((x: any) => x.id === sample.id));
  await j('POST', `/tracks/${sample.id}/plays`, { profileId: kidId }, token);
  const hist = await j('GET', `/profiles/${kidId}/history`, undefined, token);
  ok('profiles: play attributed + listed', hist.status === 200 && (hist.data?.tracks ?? []).some((x: any) => x.id === sample.id));
  ok('profiles: default swap', (await j('POST', `/profiles/${kidId}/default`, undefined, token)).status === 200);
  ok('profiles: deleting the default is refused', (await j('DELETE', `/profiles/${kidId}`, undefined, token)).status === 409);
  ok('profiles: delete a non-default', (await j('DELETE', `/profiles/${defId}`, undefined, token)).status === 200);
  ok('profiles: anonymous is 401', (await j('GET', '/profiles', undefined, null)).status === 401);
}

// 8. real ingest run → watcher + webhook (in-process, network-tolerant)
await prisma.sourceConfig.upsert({ where: { key: 'tehranmusic' }, update: { enabled: true }, create: { key: 'tehranmusic', enabled: true } });
const srvB = await listen(4600);
const hook2 = await prisma.webhook.create({ data: { url: 'http://localhost:4600/hook', events: ['ingest.completed', 'download.fulfilled'] } });
const run = await runSource('tehranmusic', 1);
ok('runSource returns a ledger id', !!run.ledgerId, JSON.stringify(run));
// dispatch is intentionally fire-and-forget, so poll rather than assume a fixed delay.
let gotIngest = inbox().some((x) => x.event === 'ingest.completed');
for (let i = 0; i < 20 && !gotIngest; i++) {
  await new Promise((r) => setTimeout(r, 250));
  gotIngest = inbox().some((x) => x.event === 'ingest.completed');
}
ok('ingest.completed dispatched', gotIngest);
srvB.close();
await prisma.webhook.deleteMany({ where: { id: hook2.id } });

// cleanup
if (taskId) await prisma.downloadTask.deleteMany({ where: { id: taskId } });
if (failHookId) await prisma.webhook.deleteMany({ where: { id: failHookId } });
if (whId) await prisma.webhook.deleteMany({ where: { id: whId } });
if (keyId) await prisma.apiKey.deleteMany({ where: { id: keyId } });
await prisma.playEvent.deleteMany({ where: { userId } });
await prisma.user.deleteMany({ where: { id: userId } });
await prisma.config.deleteMany({ where: { key: 'registrationEnabled' } });
await prisma.auditLog.deleteMany({ where: { actorEmail: email } });

console.log(`\nLIVE SMOKE: ${pass} passed, ${fail} failed\n`);
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
