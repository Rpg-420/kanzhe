import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession, hashApiKey, hashPassword } from './auth';
import {
  appendToQueue,
  chatKey,
  consumeChatLinkToken,
  createChatLinkToken,
  keyRejection,
  linkChat,
  maskKey,
  parseCommand,
  queueFromChat,
  unlinkChat,
  verifyChatLinkToken,
  type TelegramDb,
  type TrackSummary,
} from './telegram';

// ── pure parser ────────────────────────────────────────────────────────────
test('parseCommand strips the @botname suffix Telegram adds in groups', () => {
  assert.deepEqual(parseCommand('/start@kanzhe_bot'), { command: 'start', args: '' });
  assert.deepEqual(parseCommand('/queue@Kanzhe_Music_Bot محسن یگانه'), { command: 'queue', args: 'محسن یگانه' });
});

test('parseCommand folds the command case but keeps multi-word args in order', () => {
  assert.deepEqual(parseCommand('/Queue  Tantei   Nights '), { command: 'queue', args: 'Tantei Nights' });
  assert.deepEqual(parseCommand('/SEARCH محسن یگانه'), { command: 'search', args: 'محسن یگانه' });
});

test('parseCommand returns empty args for commands that take none', () => {
  assert.deepEqual(parseCommand('/now'), { command: 'now', args: '' });
  assert.deepEqual(parseCommand('/unlink'), { command: 'unlink', args: '' });
  // A trailing space is not an argument.
  assert.deepEqual(parseCommand('/link   '), { command: 'link', args: '' });
});

test('parseCommand ignores anything that is not one of our commands', () => {
  for (const text of ['', '   ', 'سلام', '/', '/unknown foo', 'search tantei', '/startt', null, undefined]) {
    assert.equal(parseCommand(text), null, `expected null for ${JSON.stringify(text)}`);
  }
});

test('parseCommand accepts every command in TELEGRAM_COMMANDS, including /help', () => {
  assert.deepEqual(parseCommand('/help'), { command: 'help', args: '' });
  assert.deepEqual(parseCommand('/Help@kanzhe_bot'), { command: 'help', args: '' });
});

test('parseCommand only strips a suffix, never a mid-word @', () => {
  // `/link kanzhe_…@x` is an argument, not a bot target.
  assert.deepEqual(parseCommand('/link kanzhe_abc@x'), { command: 'link', args: 'kanzhe_abc@x' });
});

// ── key masking + refusal reasons ──────────────────────────────────────────
test('maskKey never returns a usable key', () => {
  const raw = `kanzhe_${'a'.repeat(48)}`;
  const shown = maskKey(raw);
  // 14 characters: `kanzhe_` plus 7 — the same slice as the stored `prefix`.
  assert.equal(shown, 'kanzhe_aaaaaaa…');
  assert.ok(shown.length <= 15);
  assert.ok(!shown.includes('a'.repeat(20)), 'only the prefix survives');
  assert.equal(maskKey('nonsense'), '****');
  assert.equal(maskKey(''), '****');
  assert.equal(maskKey(null), '****');
});

test('keyRejection explains unknown, revoked and expired keys in plain English', () => {
  assert.match(keyRejection(null) ?? '', /not recognised/);
  assert.match(keyRejection({ revokedAt: new Date(), expiresAt: null }) ?? '', /revoked/);
  const past = new Date(Date.now() - 1000);
  assert.match(keyRejection({ revokedAt: null, expiresAt: past }) ?? '', /expired/);
  assert.equal(keyRejection({ revokedAt: null, expiresAt: null }), null);
  assert.equal(keyRejection({ revokedAt: null, expiresAt: new Date(Date.now() + 60_000) }), null);
});

test('chatKey normalises numeric and string chat ids to the stored form', () => {
  assert.equal(chatKey(123456789), '123456789');
  assert.equal(chatKey(' 123456789 '), '123456789');
});

// ── queue arithmetic ───────────────────────────────────────────────────────
test('appendToQueue puts a new track at the end and reports its 1-based place', () => {
  const first = appendToQueue([], 't1');
  assert.deepEqual(first, { queueIds: ['t1'], position: 1, alreadyQueued: false });
  const second = appendToQueue(first.queueIds, 't2');
  assert.deepEqual(second, { queueIds: ['t1', 't2'], position: 2, alreadyQueued: false });
});

test('appendToQueue never duplicates a track that is already queued', () => {
  const res = appendToQueue(['t1', 't2', 't3'], 't2');
  assert.equal(res.alreadyQueued, true);
  assert.equal(res.position, 2);
  assert.deepEqual(res.queueIds, ['t1', 't2', 't3']);
});

test('appendToQueue stays bounded at 100 by dropping the oldest entry', () => {
  const full = Array.from({ length: 100 }, (_, i) => `t${i}`);
  const res = appendToQueue(full, 'new');
  assert.equal(res.queueIds.length, 100);
  assert.equal(res.queueIds[0], 't1', 'the oldest fell off');
  assert.equal(res.queueIds[99], 'new');
  assert.equal(res.position, 100);
});

// ── an in-memory Prisma stand-in, so the DB rules run without Postgres ─────
interface Seed {
  keys?: Array<{ keyHash: string; userId: string; revokedAt?: Date | null; expiresAt?: Date | null; displayName?: string }>;
  links?: Array<{ chatId: string; userId: string }>;
  sync?: Array<{ userId: string; queueIds: string[] }>;
  tracks?: TrackSummary[];
}

function memoryDb(seed: Seed = {}) {
  const keys = seed.keys ?? [];
  const links = new Map((seed.links ?? []).map((l) => [l.chatId, l.userId]));
  const sync = new Map((seed.sync ?? []).map((s) => [s.userId, [...s.queueIds]]));
  const tracks = seed.tracks ?? [];
  const db = {
    apiKey: {
      async findUnique({ where }: any) {
        const key = keys.find((k) => k.keyHash === where.keyHash);
        if (!key) return null;
        return {
          userId: key.userId,
          revokedAt: key.revokedAt ?? null,
          expiresAt: key.expiresAt ?? null,
          user: { displayName: key.displayName ?? 'listener' },
        };
      },
    },
    telegramLink: {
      async findUnique({ where }: any) {
        return links.has(where.chatId) ? { chatId: where.chatId, userId: links.get(where.chatId) } : null;
      },
      async findFirst({ where }: any) {
        for (const [chatId, userId] of links) if (userId === where.userId) return { chatId, userId };
        return null;
      },
      async upsert({ where, create, update }: any) {
        const userId = (create?.userId ?? update?.userId) as string;
        links.set(where.chatId, userId);
        return { chatId: where.chatId, userId };
      },
      async deleteMany({ where }: any) {
        let count = 0;
        for (const [chatId, userId] of [...links]) {
          if ((where.chatId && where.chatId === chatId) || (where.userId && where.userId === userId)) {
            links.delete(chatId);
            count += 1;
          }
        }
        return { count };
      },
    },
    deviceSync: {
      async findUnique({ where }: any) {
        return sync.has(where.userId) ? { queueIds: [...sync.get(where.userId)!] } : null;
      },
      async upsert({ where, create, update }: any) {
        const queueIds = (create?.queueIds ?? update?.queueIds) as string[];
        sync.set(where.userId, [...queueIds]);
        return { userId: where.userId, queueIds };
      },
    },
    track: {
      async findMany({ take }: any) {
        return tracks.slice(0, take ?? tracks.length);
      },
    },
  } as unknown as TelegramDb;
  return { db, links, sync };
}

// ── linkChat ───────────────────────────────────────────────────────────────
const KEY = `kanzhe_${'a'.repeat(48)}`;

test('linkChat refuses a value that is not a bot key, without touching the DB', async () => {
  const { db, links } = memoryDb();
  const res = await linkChat(42, 'hunter2', { db });
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.code, 'malformed');
  assert.equal(links.size, 0);
});

test('linkChat refuses an unknown key with a plain-English reason', async () => {
  const { db } = memoryDb();
  const res = await linkChat(42, KEY, { db });
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.code, 'unknown');
  assert.match(!res.ok ? res.reason : '', /not recognised/);
});

test('linkChat refuses revoked and expired keys', async () => {
  const revoked = memoryDb({ keys: [{ keyHash: hashApiKey(KEY), userId: 'u1', revokedAt: new Date() }] });
  const r1 = await linkChat(42, KEY, { db: revoked.db });
  assert.equal(!r1.ok && r1.code, 'revoked');

  const expired = memoryDb({ keys: [{ keyHash: hashApiKey(KEY), userId: 'u1', expiresAt: new Date(Date.now() - 1000) }] });
  const r2 = await linkChat(42, KEY, { db: expired.db });
  assert.equal(!r2.ok && r2.code, 'expired');
});

test('linkChat refuses to steal a chat already linked to another account', async () => {
  const state = memoryDb({
    keys: [{ keyHash: hashApiKey(KEY), userId: 'u1', displayName: 'Sara' }],
    links: [{ chatId: '42', userId: 'someone-else' }],
  });
  const res = await linkChat(42, KEY, { db: state.db });
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.code, 'claimed');
  assert.match(!res.ok ? res.reason : '', /another account/);
  assert.equal(state.links.get('42'), 'someone-else', 'ownership must not change');
});

test('linkChat lets the same owner re-bind their own chat', async () => {
  const state = memoryDb({
    keys: [{ keyHash: hashApiKey(KEY), userId: 'u1', displayName: 'Sara' }],
    links: [{ chatId: '42', userId: 'u1' }],
  });
  const res = await linkChat(42, KEY, { db: state.db });
  assert.deepEqual(res, { ok: true, username: 'Sara' });
  assert.equal(state.links.get('42'), 'u1');
});

test('linkChat ignores surrounding whitespace in the pasted key', async () => {
  const state = memoryDb({ keys: [{ keyHash: hashApiKey(KEY), userId: 'u1' }] });
  const res = await linkChat('42', `  ${KEY}\n`, { db: state.db });
  assert.equal(res.ok, true);
});

// ── unlinkChat ─────────────────────────────────────────────────────────────
test('unlinkChat removes the binding and is idempotent', async () => {
  const state = memoryDb({ links: [{ chatId: '42', userId: 'u1' }] });
  assert.deepEqual(await unlinkChat(42, { db: state.db }), { ok: true, removed: true });
  assert.deepEqual(await unlinkChat(42, { db: state.db }), { ok: true, removed: false });
});

// ── queueFromChat ──────────────────────────────────────────────────────────
test('queueFromChat asks for /link first when the chat is not linked', async () => {
  const { db } = memoryDb();
  const res = await queueFromChat(42, 'tantei', { db });
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.reason, 'no link');
  assert.match(!res.ok ? res.detail : '', /\/link/);
});

test('queueFromChat says so when the archive has no match', async () => {
  const { db, sync } = memoryDb({ links: [{ chatId: '42', userId: 'u1' }] });
  const res = await queueFromChat(42, 'nothing here', { db });
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.reason, 'no match');
  assert.equal(sync.has('u1'), false, 'nothing was queued');
});

test('queueFromChat rejects an empty query before searching', async () => {
  const { db } = memoryDb({ links: [{ chatId: '42', userId: 'u1' }], tracks: [{ id: 't1', title: 'X', artistName: 'Y' }] });
  const res = await queueFromChat(42, '   ', { db });
  assert.equal(!res.ok && res.reason, 'empty query');
});

test('queueFromChat appends the best match to the linked account queue', async () => {
  const state = memoryDb({
    links: [{ chatId: '42', userId: 'u1' }],
    sync: [{ userId: 'u1', queueIds: ['old'] }],
    tracks: [{ id: 't9', title: 'Tantei', artistName: 'Sana' }],
  });
  const res = await queueFromChat(42, 'tantei', { db: state.db });
  assert.equal(res.ok, true);
  assert.deepEqual(res.ok ? res.track : null, { id: 't9', title: 'Tantei', artistName: 'Sana' });
  assert.equal(res.ok && res.position, 2);
  assert.deepEqual(state.sync.get('u1'), ['old', 't9']);
});

test('queueFromChat reports a track that is already queued instead of duplicating it', async () => {
  const { db, sync } = memoryDb({
    links: [{ chatId: '42', userId: 'u1' }],
    sync: [{ userId: 'u1', queueIds: ['t9'] }],
    tracks: [{ id: 't9', title: 'Tantei', artistName: 'Sana' }],
  });
  const res = await queueFromChat(42, 'tantei', { db });
  assert.equal(res.ok, true);
  assert.equal(res.ok && res.alreadyQueued, true);
  assert.equal(res.ok && res.position, 1);
  assert.deepEqual(sync.get('u1'), ['t9']);
});

// ── one-time REST link tokens ──────────────────────────────────────────────
test('a chat-scoped link token is verified by signature, expiry and chat binding', () => {
  const secret = 'unit-test-secret';
  const token = createChatLinkToken('12345', secret, 1000);
  assert.equal(verifyChatLinkToken(token, '12345', secret, 2000), true);
  assert.equal(verifyChatLinkToken(token, '999', secret, 2000), false, 'bound to its chat');
  assert.equal(verifyChatLinkToken(token, '12345', 'other-secret', 2000), false, 'wrong secret');
  const expired = createChatLinkToken('12345', secret, 1000);
  assert.equal(verifyChatLinkToken(expired, '12345', secret, 1000 + 11 * 60 * 1000), false, 'expired');
});

// ── against the real database + the REST mirror ────────────────────────────
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
// Telegram chat ids are numeric (negative in groups) and the REST mirror validates
// that, so the fixtures use the real shape rather than a readable label.
const chatStamp = Date.now();
const chatFor = (n: number) => `-100${chatStamp}${n}`;
const users: string[] = [];
const tracks: string[] = [];
let userId = '';
let token = '';
let apiKeyRaw = '';
let trackId = '';

before(async () => {
  // The REST link route verifies HMAC tokens with this secret in-process.
  // dotenv may already have loaded a different TELEGRAM_BOT_TOKEN from apps/api/.env,
  // so set it explicitly — `??=` would leave the file value in place.
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-test-secret';
  try {
    await prisma.$queryRaw`select 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;

  const user = await prisma.user.create({
    data: {
      email: `tg-${stamp}@kanzhe.test`,
      displayName: `Telegram ${stamp.slice(-4)}`,
      passwordHash: await hashPassword('Passw0rd!telegram'),
    },
    select: { id: true },
  });
  userId = user.id;
  users.push(user.id);
  token = (await createSession(user.id)).token;

  apiKeyRaw = `kanzhe_${crypto.randomBytes(24).toString('hex')}`;
  await prisma.apiKey.create({
    data: { name: `tg-${stamp}`, prefix: apiKeyRaw.slice(0, 12), keyHash: hashApiKey(apiKeyRaw), userId: user.id, scopes: ['tracks:read'] },
  });

  const track = await prisma.track.create({
    data: { slug: `tg-track-${stamp}`, title: `Telegram Probe ${stamp}`, artistName: `Tg Artist ${stamp}`, streamUrl: `/api/v1/media/tg-${stamp}` },
    select: { id: true },
  });
  trackId = track.id;
  tracks.push(track.id);
});

after(async () => {
  if (!db || !app) return;
  await prisma.telegramLink.deleteMany({ where: { userId: { in: users } } }).catch(() => undefined);
  await prisma.deviceSync.deleteMany({ where: { userId: { in: users } } }).catch(() => undefined);
  await prisma.apiKey.deleteMany({ where: { userId: { in: users } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: tracks } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

const auth = { get authorization() { return `Bearer ${token}`; } };

withDb('a link token is single-use across restarts (DB-backed, not a local Set)', async () => {
  const secret = 'telegram-test-secret';
  const chat = chatFor(9);
  const fresh = createChatLinkToken(chat, secret);
  assert.equal(await consumeChatLinkToken(userId, fresh, chat, secret), chat);
  // A second account (or a replay after an API restart) must not be able to use it.
  assert.equal(await consumeChatLinkToken(userId, fresh, chat, secret), null);
  const rows = await prisma.telegramLinkToken.count({ where: { userId } });
  assert.equal(rows, 1);
});

withDb('linkChat stores the binding and never persists the raw key', async () => {
  const chat = chatFor(1);
  const res = await linkChat(chat, apiKeyRaw);
  assert.equal(res.ok, true);
  const link = await prisma.telegramLink.findUnique({ where: { chatId: chat } });
  assert.equal(link?.userId, userId);
  // Nothing anywhere holds the plaintext key.
  const keys = await prisma.apiKey.findMany({ where: { userId } });
  assert.ok(!keys.some((k) => k.keyHash === apiKeyRaw || k.prefix === apiKeyRaw));
  await unlinkChat(chat);
});

withDb('queueFromChat resolves the real link and queues the real track', async () => {
  const chat = chatFor(2);
  await linkChat(chat, apiKeyRaw);
  const res = await queueFromChat(chat, `Telegram Probe ${stamp}`);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.ok && res.track.id, trackId);
  const sync = await prisma.deviceSync.findUnique({ where: { userId } });
  assert.ok(sync?.queueIds.includes(trackId));
  // Second time: reported, not duplicated.
  const again = await queueFromChat(chat, `Telegram Probe ${stamp}`);
  assert.equal(again.ok && again.alreadyQueued, true);
  const after = await prisma.deviceSync.findUnique({ where: { userId } });
  assert.equal(after?.queueIds.filter((id) => id === trackId).length, 1);
  await unlinkChat(chat);
});

withDb('GET/POST/DELETE /me/telegram mirror the chat link over the session', async () => {
  const chat = chatFor(3);

  const anonymous = await app!.inject({ method: 'GET', url: '/api/v1/me/telegram' });
  assert.equal(anonymous.statusCode, 401);

  const initial = await app!.inject({ method: 'GET', url: '/api/v1/me/telegram', headers: auth });
  assert.equal(initial.statusCode, 200, initial.body);
  assert.equal((initial.json() as { linked: boolean }).linked, false);

  const bad = await app!.inject({ method: 'POST', url: '/api/v1/me/telegram/link', headers: auth, payload: { chatId: 'not-a-chat' } });
  assert.equal(bad.statusCode, 400, bad.body);

  const linked = await app!.inject({
    method: 'POST',
    url: '/api/v1/me/telegram/link',
    headers: auth,
    payload: { chatId: chat, token: createChatLinkToken(chat, 'telegram-test-secret') },
  });
  assert.equal(linked.statusCode, 200, linked.body);

  const status = await app!.inject({ method: 'GET', url: '/api/v1/me/telegram', headers: auth });
  assert.deepEqual((status.json() as { linked: boolean; chatId: string }).chatId, chat);

  const queued = await app!.inject({ method: 'POST', url: '/api/v1/me/telegram/queue', headers: auth, payload: { query: `Telegram Probe ${stamp}` } });
  assert.equal(queued.statusCode, 200, queued.body);
  assert.equal((queued.json() as { track: { id: string } }).track.id, trackId);

  const miss = await app!.inject({ method: 'POST', url: '/api/v1/me/telegram/queue', headers: auth, payload: { query: `no-such-track-${stamp}` } });
  assert.equal(miss.statusCode, 404, miss.body);

  const removed = await app!.inject({ method: 'DELETE', url: '/api/v1/me/telegram', headers: auth });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal((removed.json() as { removed: number }).removed >= 1, true);
  assert.equal(await prisma.telegramLink.count({ where: { chatId: chat } }), 0);
});

withDb('a chat already linked to someone else cannot be stolen over REST', async () => {
  const chat = chatFor(4);
  const other = await prisma.user.create({
    data: {
      email: `tg-other-${stamp}@kanzhe.test`,
      displayName: `Other ${stamp.slice(-4)}`,
      passwordHash: await hashPassword('Passw0rd!telegram'),
    },
    select: { id: true },
  });
  users.push(other.id);
  await prisma.telegramLink.create({ data: { chatId: chat, userId: other.id } });

  const res = await app!.inject({
    method: 'POST',
    url: '/api/v1/me/telegram/link',
    headers: auth,
    payload: { chatId: chat, token: createChatLinkToken(chat, 'telegram-test-secret') },
  });
  // The route reads TELEGRAM_BOT_TOKEN; make the test secret the one it sees.
  assert.equal(res.statusCode, 409, res.body);
  const row = await prisma.telegramLink.findUnique({ where: { chatId: chat } });
  assert.equal(row?.userId, other.id, 'still owned by the first account');
});
