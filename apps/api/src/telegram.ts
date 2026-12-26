/**
 * Telegram ↔ account bridge — "queue this for me" from chat (Phase 7).
 *
 * The chat side is deliberately dumb: a chat has no session, so it proves who it
 * is with an API key (`/link kanzhe_…`). Only the sha256 hash of a key is ever
 * stored (see api-keys.ts / auth.ts), so this module hashes the pasted key and
 * looks it up — it never logs or echoes the key back, only a masked prefix.
 *
 * Everything that decides something is a pure function (`parseCommand`,
 * `maskKey`, `keyRejection`, `appendToQueue`) so the rules are unit-tested
 * without a database; the thin DB functions below take an injectable client.
 */
import crypto from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { prisma } from './db';
import { readPublishedRelease } from './app-release';
import { postNextChannelTrack, postPinnedChannelIndex } from './channel-post';
import { createSupportTicket, getChatPrefs, isAdminChat, listPublicPlaylists, pendingReport, setChatPref, statusReport } from './bot-services';
import { createSession, hashApiKey, userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import { trackSearchArms, wordFoldArm } from './lib/search-core';
import { openSecretSafe } from './lib/secrets';

/**
 * Base URL for the Bot API. Countries/servers where api.telegram.org is
 * filtered point TELEGRAM_API_BASE at a relay (the Cloudflare Worker at
 * gw.rpg.biz.id forwards /bot<TOKEN>/... to Telegram). Trailing slash ignored.
 */
/** Token for operational alerts (prefers the dedicated admin bot when set). */
export function adminBotToken(env: NodeJS.ProcessEnv = process.env): string {
  return (env.TELEGRAM_ADMIN_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN || '').trim();
}

export function telegramApiBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.TELEGRAM_API_BASE || 'https://api.telegram.org').trim().replace(/\/+$/, '');
}


/**
 * One-time link tokens for the REST mirror. The bot issues a token inside the
 * chat (proving control of that chat); the web panel pastes it with the chat id.
 * The token is an HMAC over chatId+expiry, so a pasted id alone can never claim
 * someone else's chat. One-use is a DATABASE row, not a process-local Set: a
 * restart must not make every still-valid token replayable on a second account.
 */
export const LINK_TOKEN_TTL_MS = 10 * 60 * 1000;

function linkSecret(): string {
  return process.env.TELEGRAM_BOT_TOKEN ?? process.env.KANZHE_BACKUP_KEY ?? '';
}

export function createChatLinkToken(chatId: string, secret = linkSecret(), now = Date.now()): string {
  if (!secret) throw new Error('TELEGRAM_BOT_TOKEN is required to issue link tokens');
  const payload = Buffer.from(JSON.stringify({ chatId: String(chatId), exp: now + LINK_TOKEN_TTL_MS })).toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

/**
 * Verify the HMAC + expiry and return the chat id bound to the token.
 * Does not consume it — callers decide when the one-time mark is spent.
 */
export function readChatLinkToken(token: string, secret = linkSecret(), now = Date.now()): { chatId: string; mac: string; exp: number } | null {
  if (!secret) return null;
  const [payload, mac, extra] = String(token ?? '').trim().split('.');
  if (!payload || !mac || extra) return null;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const given = Buffer.from(mac);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
  let data: { chatId?: string; exp?: number };
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  if (typeof data.chatId !== 'string' || !data.chatId) return null;
  if (typeof data.exp !== 'number' || data.exp <= now) return null;
  return { chatId: data.chatId, mac, exp: data.exp };
}

/**
 * The bot token, resolved the way the webhook resolves it: environment first,
 * then the `auth.telegramBotToken` admin setting, so a self-hosted install can
 * rotate the token without a redeploy.
 */
export async function resolveBotToken(): Promise<string> {
  // An explicitly present variable wins even when it is empty: setting
  // `TELEGRAM_BOT_TOKEN=` is how an operator turns the bot off without deleting
  // the stored token, and it is the only way a test can pin "no token" on a
  // machine whose database already holds one.
  if ('TELEGRAM_BOT_TOKEN' in process.env) return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const row = await prisma.config.findUnique({ where: { key: 'auth.telegramBotToken' } }).catch(() => null);
  // Rows written since the token became a sealed secret open here; a value that
  // will not open (key rotated away) reads as "no token" rather than as garbage.
  return (openSecretSafe(row?.value) ?? '').trim();
}

/**
 * Sends one HTML message through the bot and reports whether Telegram accepted
 * it. A missing token or an unreachable Telegram returns `false` instead of
 * throwing: the callers are a webhook (which must always ack) and password
 * recovery (which must never reveal whether delivery worked).
 */
export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
  opts: { disablePreview?: boolean; parseMode?: 'HTML' | 'none'; replyMarkup?: unknown; token?: string } = {},
): Promise<boolean> {
  if (chatId === undefined || chatId === null || !String(chatId).trim() || !text) return false;
  const botToken = opts.token ?? (await resolveBotToken());
  if (!botToken) return false;
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    disable_web_page_preview: opts.disablePreview ?? false,
  };
  // Campaign copy is typed by an operator as plain text: sending it with
  // parse_mode HTML would let a stray `<` make Telegram reject the message.
  if (opts.parseMode !== 'none') payload.parse_mode = 'HTML';
  if (opts.replyMarkup !== undefined) payload.reply_markup = opts.replyMarkup;
  try {
    const res = await fetch(`${telegramApiBase()}/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Verify the HMAC, expiry and chat binding. Pure: one-use enforcement lives in
 * `consumeChatLinkToken` below so it survives an API restart.
 */
export function verifyChatLinkToken(token: string, chatId: string, secret = linkSecret(), now = Date.now()): boolean {
  const parsed = readChatLinkToken(token, secret, now);
  return !!parsed && parsed.chatId === String(chatId);
}

/** Validate a pasted token and return its chat id, or null when malformed. */
export function redeemChatLinkToken(token: string, secret = linkSecret(), now = Date.now()): string | null {
  return readChatLinkToken(token, secret, now)?.chatId ?? null;
}

/**
 * Atomically spend a token for one account. The `TelegramLinkToken.tokenHash`
 * UNIQUE constraint is the one-use guard: a concurrent or later replay by
 * another account fails with P2002. The bot never knows a userId, so the row is
 * created at redemption time with the expiry carried inside the signed token.
 * `expectedChatId` binds the web form's chat id to the token.
 */
export async function consumeChatLinkToken(
  userId: string,
  token: string,
  expectedChatId?: string,
  secret = linkSecret(),
  now = Date.now(),
): Promise<string | null> {
  const parsed = readChatLinkToken(token, secret, now);
  if (!parsed) return null;
  if (expectedChatId !== undefined && parsed.chatId !== String(expectedChatId)) return null;
  const tokenHash = crypto.createHash('sha256').update(parsed.mac).digest('hex');
  try {
    await prisma.telegramLinkToken.create({
      data: { userId, tokenHash, expiresAt: new Date(parsed.exp) },
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') return null; // already spent
    throw err;
  }
  // Best-effort housekeeping: expired rows are never needed again.
  void prisma.telegramLinkToken.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }).catch(() => null);
  return parsed.chatId;
}

// ── the slice of Prisma these helpers touch (so tests can pass a fake) ──────
export interface TelegramDb {
  apiKey: { findUnique(args: any): Promise<any> };
  telegramLink: {
    findUnique(args: any): Promise<any>;
    findFirst(args: any): Promise<any>;
    upsert(args: any): Promise<any>;
    deleteMany(args: any): Promise<any>;
  };
  deviceSync: {
    findUnique(args: any): Promise<any>;
    upsert(args: any): Promise<any>;
    updateMany?(args: any): Promise<{ count: number }>;
    createMany?(args: any): Promise<any>;
  };
  track: { findMany(args: any): Promise<any> };
}

export interface TelegramDeps {
  db?: TelegramDb;
}

function client(deps?: TelegramDeps): TelegramDb {
  return (deps?.db ?? (prisma as unknown as TelegramDb)) as TelegramDb;
}

// ── command parsing (pure) ─────────────────────────────────────────────────
/** Raw Bot API call (any method). Returns {ok, description} and never throws. */
export async function callTelegram(method: string, payload: Record<string, unknown>, token?: string): Promise<{ ok: boolean; description?: string; result?: unknown }> {
  const botToken = token ?? (await resolveBotToken());
  if (!botToken) return { ok: false, description: 'bot token not configured' };
  try {
    const res = await fetch(`${telegramApiBase()}/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };
    return { ok: Boolean(json.ok), description: json.description, result: json.result };
  } catch (err) {
    return { ok: false, description: err instanceof Error ? err.message : 'request failed' };
  }
}

/** Send a playable audio message (Telegram fetches the URL itself). */
export async function sendTelegramAudio(
  chatId: string | number,
  audioUrl: string,
  opts: { title?: string; performer?: string; caption?: string; duration?: number; thumbnail?: string | null; replyMarkup?: unknown; token?: string } = {},
): Promise<boolean> {
  const payload: Record<string, unknown> = { chat_id: chatId, audio: audioUrl };
  if (opts.title) payload.title = opts.title.slice(0, 64);
  if (opts.performer) payload.performer = opts.performer.slice(0, 64);
  if (opts.duration && opts.duration > 0) payload.duration = Math.round(opts.duration);
  if (opts.caption) {
    payload.caption = opts.caption;
    payload.parse_mode = 'HTML';
  }
  if (opts.thumbnail && /^https?:\/\//.test(opts.thumbnail)) payload.thumbnail = opts.thumbnail;
  if (opts.replyMarkup !== undefined) payload.reply_markup = opts.replyMarkup;
  const res = await callTelegram('sendAudio', payload, opts.token);
  return res.ok;
}

/** Upload audio bytes as a named audio message (Telegram shows «artist - title» as the file name). */
export async function sendTelegramAudioUpload(
  chatId: string | number,
  bytes: Buffer,
  filename: string,
  opts: { title?: string; performer?: string; caption?: string; duration?: number; thumbnail?: string | null; replyMarkup?: unknown; token?: string } = {},
): Promise<boolean> {
  const botToken = opts.token ?? (await resolveBotToken());
  if (!botToken) return false;
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('audio', new Blob([bytes as unknown as BlobPart], { type: 'audio/mpeg' }), filename);
    if (opts.title) fd.append('title', opts.title.slice(0, 64));
    if (opts.performer) fd.append('performer', opts.performer.slice(0, 64));
    if (opts.duration && opts.duration > 0) fd.append('duration', String(Math.round(opts.duration)));
    if (opts.caption) {
      fd.append('caption', opts.caption);
      fd.append('parse_mode', 'HTML');
    }
    if (opts.thumbnail && /^https?:\/\//.test(opts.thumbnail)) fd.append('thumbnail', opts.thumbnail);
    if (opts.replyMarkup !== undefined) fd.append('reply_markup', JSON.stringify(opts.replyMarkup));
    const res = await fetch(`${telegramApiBase()}/bot${botToken}/sendAudio`, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(120000),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

/** Send a photo message by URL with an HTML caption. */
export async function sendTelegramPhoto(
  chatId: string | number,
  photoUrl: string,
  opts: { caption?: string; replyMarkup?: unknown; token?: string } = {},
): Promise<boolean> {
  const payload: Record<string, unknown> = { chat_id: chatId, photo: photoUrl };
  if (opts.caption) {
    payload.caption = opts.caption;
    payload.parse_mode = 'HTML';
  }
  if (opts.replyMarkup !== undefined) payload.reply_markup = opts.replyMarkup;
  const res = await callTelegram('sendPhoto', payload, opts.token);
  return res.ok;
}

/** Upload a local file as a document (multipart through the Worker relay). */
export async function sendTelegramDocument(
  chatId: string | number,
  filePath: string,
  filename: string,
  opts: { caption?: string; replyMarkup?: unknown; token?: string; mime?: string } = {},
): Promise<boolean> {
  const botToken = opts.token ?? (await resolveBotToken());
  if (!botToken) return false;
  try {
    const bytes = await readFile(filePath);
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    if (opts.caption) {
      fd.append('caption', opts.caption);
      fd.append('parse_mode', 'HTML');
    }
    if (opts.replyMarkup !== undefined) fd.append('reply_markup', JSON.stringify(opts.replyMarkup));
    fd.append('document', new Blob([bytes as unknown as BlobPart], { type: opts.mime || 'application/octet-stream' }), filename);
    const res = await fetch(`${telegramApiBase()}/bot${botToken}/sendDocument`, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(120000),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

/** Upload an OGG/Opus clip as a voice message (round bubble). */
export async function sendTelegramVoice(
  chatId: string | number,
  ogg: Buffer,
  opts: { duration?: number; token?: string; replyMarkup?: unknown } = {},
): Promise<boolean> {
  const botToken = opts.token ?? (await resolveBotToken());
  if (!botToken) return false;
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    if (opts.duration) fd.append('duration', String(Math.round(opts.duration)));
    if (opts.replyMarkup !== undefined) fd.append('reply_markup', JSON.stringify(opts.replyMarkup));
    fd.append('voice', new Blob([ogg as unknown as BlobPart], { type: 'audio/ogg' }), 'demo.ogg');
    const res = await fetch(`${telegramApiBase()}/bot${botToken}/sendVoice`, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(90000),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch {
    return false;
  }
}

export const TELEGRAM_COMMANDS = ['start', 'help', 'id', 'search', 'artist', 'new', 'random', 'hot', 'app', 'support', 'site', 'settings', 'profile', 'editname', 'status', 'pending', 'playlists', 'channelpin', 'now', 'link', 'linktoken', 'unlink', 'queue'] as const;
export type TelegramCommandName = (typeof TELEGRAM_COMMANDS)[number];

export interface ParsedCommand {
  command: TelegramCommandName;
  /** Everything after the command, trimmed. Empty string when there is none. */
  args: string;
}

/**
 * `/search@kanzhe_bot محسن یگانه` → `{ command: 'search', args: 'محسن یگانه' }`.
 *
 * Telegram appends `@botname` in group chats, and `/Queue` arrives capitalised
 * from some clients, so both are normalised. Anything that is not one of our
 * commands (plain chat, empty text, `/foo`) is `null` — the bot must stay quiet
 * in a group where people are just talking.
 */
export function parseCommand(text: string | null | undefined): ParsedCommand | null {
  const raw = String(text ?? '').trim();
  if (!raw.startsWith('/')) return null;
  const match = /^\/([a-z]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(raw);
  if (!match) return null;
  const command = match[1].toLowerCase();
  if (!(TELEGRAM_COMMANDS as readonly string[]).includes(command)) return null;
  // Collapse inner whitespace: a multi-line paste must still be one query.
  const args = (match[2] ?? '').replace(/\s+/g, ' ').trim();
  return { command: command as TelegramCommandName, args };
}

// ── key handling (pure) ────────────────────────────────────────────────────
/**
 * A displayable slice of a key. `kanzhe_` + 7 hex characters is enough to tell two
 * keys apart in a log line and useless to an attacker. Nothing else is shown.
 */
export function maskKey(raw: string | null | undefined): string {
  const text = String(raw ?? '').trim();
  if (!text.startsWith('kanzhe_') || text.length < 12) return '****';
  return `${text.slice(0, 14)}…`;
}

export interface KeyShape {
  revokedAt: Date | null;
  expiresAt: Date | null;
}

/**
 * Why a key cannot be used, in plain English — or `null` when it is usable.
 * Lives apart from the query so the three refusal cases are testable without a
 * database and the bot never has to guess what went wrong.
 */
export function keyRejection(key: KeyShape | null, now = Date.now()): string | null {
  if (!key) return 'this API key is not recognised — copy a fresh one from the admin panel';
  if (key.revokedAt) return 'this API key was revoked — make a new one in the admin panel';
  if (key.expiresAt && key.expiresAt.getTime() <= now) return 'this API key has expired — make a new one in the admin panel';
  return null;
}

/** Our keys always carry the `kanzhe_` prefix; refuse early instead of hashing junk. */
export function looksLikeApiKey(raw: string): boolean {
  return /^kanzhe_[0-9a-f]{16,}$/i.test(raw.trim());
}

// ── queue arithmetic (pure) ────────────────────────────────────────────────
export const QUEUE_LIMIT = 100;

/**
 * Append one track id to a DeviceSync queue.
 *
 * Bounded at QUEUE_LIMIT: the oldest entry falls off rather than the new one
 * being refused, so `/queue` keeps working once a listener has 100 tracks lined
 * up. A track already in the queue is never added twice — the caller says so and
 * reports the position it already has.
 */
export function appendToQueue(
  queue: readonly string[] | null | undefined,
  trackId: string,
): { queueIds: string[]; position: number; alreadyQueued: boolean } {
  const current = (queue ?? []).filter((id): id is string => typeof id === 'string' && id.length > 0);
  const existing = current.indexOf(trackId);
  if (existing >= 0) return { queueIds: current, position: existing + 1, alreadyQueued: true };
  const next = [...current, trackId].slice(-QUEUE_LIMIT);
  return { queueIds: next, position: next.length, alreadyQueued: false };
}

// ── linking ────────────────────────────────────────────────────────────────
export interface TrackSummary {
  id: string;
  title: string;
  artistName: string;
}

export type LinkResult =
  | { ok: true; username: string }
  | { ok: false; code: 'malformed' | 'unknown' | 'revoked' | 'expired' | 'claimed'; reason: string };

/** Normalise a Telegram chat id into the string key the table stores. */
export function chatKey(chatId: string | number): string {
  return String(chatId).trim();
}

/**
 * Bind a chat to the account that owns `apiKey`, replacing any previous binding
 * for that chat. The key is hashed, never stored or returned.
 */
export async function linkChat(chatId: string | number, apiKey: string, deps?: TelegramDeps): Promise<LinkResult> {
  const chat = chatKey(chatId);
  // Keys are lower-case hex. Normalise before hashing so a pasted uppercase key
  // (accepted by looksLikeApiKey's /i) still authenticates the same account.
  const raw = String(apiKey ?? '').trim().toLowerCase();
  if (!chat) return { ok: false, code: 'malformed', reason: 'this chat has no id — that should not happen; try again' };
  if (!looksLikeApiKey(raw)) {
    return { ok: false, code: 'malformed', reason: 'that is not a Kanzhe Radio bot key — a key starts with kanzhe_' };
  }
  const key = await client(deps).apiKey.findUnique({
    where: { keyHash: hashApiKey(raw) },
    select: { userId: true, revokedAt: true, expiresAt: true, user: { select: { displayName: true } } },
  });
  const problem = keyRejection(key);
  if (problem || !key) {
    const code = !key ? 'unknown' : key.revokedAt ? 'revoked' : 'expired';
    return { ok: false, code, reason: problem ?? 'this API key is not recognised' };
  }
  // A chat belongs to exactly one account: rebinding it from another account
  // would hijack the previous owner's /queue target. Require /unlink first.
  const existing = await client(deps).telegramLink.findUnique({ where: { chatId: chat }, select: { userId: true } });
  if (existing && existing.userId !== key.userId) {
    return { ok: false, code: 'claimed', reason: 'that chat is already linked to another account — send /unlink from the chat first' };
  }
  await client(deps).telegramLink.upsert({
    where: { chatId: chat },
    update: { userId: key.userId },
    create: { chatId: chat, userId: key.userId },
  });
  return { ok: true, username: key.user.displayName };
}

/** Bind a chat to an already-authenticated user (the REST mirror of `/link`). */
export async function linkUserChat(userId: string, chatId: string | number, deps?: TelegramDeps): Promise<{ ok: true } | { ok: false; reason: string }> {
  const chat = chatKey(chatId);
  if (!chat) return { ok: false, reason: 'a chat id is required' };
  const existing = await client(deps).telegramLink.findUnique({ where: { chatId: chat }, select: { userId: true } });
  // A chat belongs to exactly one account: silently stealing it would let any
  // logged-in user hijack the target of someone else's /queue.
  if (existing && existing.userId !== userId) {
    return { ok: false, reason: 'that chat is already linked to another account — send /unlink from the chat first' };
  }
  await client(deps).telegramLink.upsert({
    where: { chatId: chat },
    update: { userId },
    create: { chatId: chat, userId },
  });
  return { ok: true };
}

export async function unlinkChat(chatId: string | number, deps?: TelegramDeps): Promise<{ ok: true; removed: boolean }> {
  const chat = chatKey(chatId);
  if (!chat) return { ok: true, removed: false };
  const { count } = await client(deps).telegramLink.deleteMany({ where: { chatId: chat } });
  return { ok: true, removed: count > 0 };
}

/** Drop every chat linked to one account (the REST `DELETE`). */
export async function unlinkUser(userId: string, deps?: TelegramDeps): Promise<{ ok: true; removed: number }> {
  const { count } = await client(deps).telegramLink.deleteMany({ where: { userId } });
  return { ok: true, removed: count };
}

// ── queue from chat ────────────────────────────────────────────────────────
export type QueueResult =
  | { ok: true; track: TrackSummary; position: number; alreadyQueued: boolean }
  | { ok: false; reason: 'no link' | 'no match' | 'empty query'; detail: string };

/** Append a track to one user's DeviceSync queue (read-modify-write, bounded). */
async function queueFor(userId: string, trackId: string, deps?: TelegramDeps): Promise<{ position: number; alreadyQueued: boolean }> {
  const db = client(deps);
  // Optimistic concurrency: only write when the queue snapshot we read is still
  // current, then retry. Two simultaneous /queue calls can no longer overwrite
  // each other and silently drop a track.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await db.deviceSync.findUnique({ where: { userId }, select: { queueIds: true } });
    const current: string[] = row?.queueIds ?? [];
    const next = appendToQueue(current, trackId);
    if (next.alreadyQueued) return { position: next.position, alreadyQueued: true };

    if (!db.deviceSync.updateMany || !db.deviceSync.createMany) {
      // Test doubles without conditional writes: keep the original behaviour.
      await db.deviceSync.upsert({
        where: { userId },
        update: { queueIds: next.queueIds },
        create: { userId, queueIds: next.queueIds },
      });
      return { position: next.position, alreadyQueued: false };
    }

    if (!row) {
      await db.deviceSync.createMany({ data: [{ userId, queueIds: next.queueIds }], skipDuplicates: true });
      const created = await db.deviceSync.findUnique({ where: { userId }, select: { queueIds: true } });
      if (created?.queueIds?.includes(trackId)) return { position: next.position, alreadyQueued: false };
      continue;
    }

    const claim = await db.deviceSync.updateMany({
      where: { userId, queueIds: { equals: current } },
      data: { queueIds: next.queueIds },
    });
    if (claim.count > 0) return { position: next.position, alreadyQueued: false };
  }
  // Contended even after retries: fail loudly rather than lose the write.
  throw new Error('queue is busy — please retry /queue');
}

/**
 * Search the archive exactly the way `GET /api/v1/tracks?q=` does (the shared
 * `trackSearchArms` folding), take the single best row and put it in the
 * caller's queue. Bounded: one row scanned, at most 100 ids kept.
 */
export async function searchAndQueue(userId: string, query: string, deps?: TelegramDeps): Promise<QueueResult> {
  const q = String(query ?? '').trim().slice(0, 200);
  if (!q) return { ok: false, reason: 'empty query', detail: 'send a song or artist name after the command' };
  const queryTracks = (arms: ReturnType<typeof trackSearchArms>) => client(deps).track.findMany({
    where: { OR: arms },
    select: { id: true, title: true, artistName: true },
    orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
    take: 1,
  }) as Promise<TrackSummary[]>;
  let rows = await queryTracks(trackSearchArms(q));
  if (rows.length === 0) {
    const wordArm = wordFoldArm(q);
    if (wordArm) rows = await queryTracks([...trackSearchArms(q), wordArm]);
  }
  const track = rows[0];
  if (!track) return { ok: false, reason: 'no match', detail: `nothing in the archive matches "${q}"` };
  const placed = await queueFor(userId, track.id, deps);
  return { ok: true, track, position: placed.position, alreadyQueued: placed.alreadyQueued };
}

/** `queueFromChat` — resolve chat → account, then queue there. */
export async function queueFromChat(chatId: string | number, query: string, deps?: TelegramDeps): Promise<QueueResult> {
  const chat = chatKey(chatId);
  const link = chat ? await client(deps).telegramLink.findUnique({ where: { chatId: chat }, select: { userId: true } }) : null;
  if (!link) {
    return {
      ok: false,
      reason: 'no link',
      detail: 'this chat is not linked to an account yet — send /link <key> first (the key is in the admin panel)',
    };
  }
  return searchAndQueue(link.userId, query, deps);
}

// ── REST mirror: /api/v1/me/telegram (session-authed) ──────────────────────
/**
 * Same three operations over the user's own session instead of a chat, so the
 * web player can show and edit the link later. Kept tiny: it moves no data that
 * the chat path cannot already move, and it never returns the chat id of anyone
 * but the caller.
 */
export async function registerTelegramRoutes(app: FastifyInstance) {
  async function me(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalAccess(user) ? user : null;
  }

  /** Personal mutations need the separate write grant; read keys stay GET-only. */
  async function meWrite(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalWrite(user) ? user : null;
  }

  app.get('/api/v1/me/telegram', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const link = await prisma.telegramLink.findFirst({
      where: { userId: user.id },
      select: { chatId: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return { linked: !!link, chatId: link?.chatId ?? null, createdAt: link?.createdAt.getTime() ?? null };
  });

  /**
   * Redeem the one-time token the bot sent to a chat. The chat id is embedded
   * in the signed token, so the web form only needs the token — no guessable
   * chat id is accepted on its own.
   */
  app.post('/api/v1/me/telegram/linktoken', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { token } = (req.body ?? {}) as { token?: unknown };
    if (typeof token !== 'string' || !token.trim()) {
      return reply.code(400).send({ error: 'توکن لازم است — آن را از ربات تلگرام بگیرید.' });
    }
    const chatId = await consumeChatLinkToken(user.id, token);
    if (!chatId) {
      return reply.code(403).send({ error: 'توکن نامعتبر است یا قبلاً استفاده شده — در چت /linktoken بزن و توکن تازه بگیر.' });
    }
    const res = await linkUserChat(user.id, chatId);
    if (!res.ok) return reply.code(409).send({ error: res.reason });
    // Tell the chat right away so the user sees the link worked.
    void sendTelegramMessage(chatId, '✅ این چت به حساب کانژه شما متصل شد. از این پس کد بازیابی و اطلاع‌رسانی‌ها همین‌جا می‌آید. برای جدا کردن: /unlink', { parseMode: 'none' }).catch(() => false);
    return { ok: true, chatId };
  });

  app.post('/api/v1/me/telegram/link', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { chatId, token } = (req.body ?? {}) as { chatId?: unknown; token?: unknown };
    if (typeof chatId !== 'string' || !/^-?\d{1,32}$/.test(chatId.trim())) {
      return reply.code(400).send({ error: 'chatId باید عددی باشد (همان شناسه‌ای که ربات نشان میدهد).' });
    }
    // A chat id is observable/guessable — it is not proof of ownership. Require
    // the one-time token the bot sent to that very chat via /linktoken.
    if (typeof token !== 'string' || !(await consumeChatLinkToken(user.id, token, chatId.trim()))) {
      return reply.code(403).send({ error: 'برای وصل کردن چت، ابتدا در همان چت /linktoken را بزن و توکنی که ربات میدهد را اینجا وارد کن.' });
    }
    const res = await linkUserChat(user.id, chatId);
    if (!res.ok) return reply.code(409).send({ error: res.reason });
    return { ok: true };
  });

  app.delete('/api/v1/me/telegram', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { removed } = await unlinkUser(user.id);
    return { ok: true, removed };
  });

  app.post('/api/v1/me/telegram/queue', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { query } = (req.body ?? {}) as { query?: unknown };
    if (typeof query !== 'string' || !query.trim()) return reply.code(400).send({ error: 'query لازم است' });
    if (query.length > 200) return reply.code(400).send({ error: 'query حداکثر ۲۰۰ کاراکتر است' });
    const res = await searchAndQueue(user.id, query);
    if (!res.ok) {
      // Honest 404: the archive holds nothing for that query, nothing was queued.
      return reply.code(404).send({ error: res.detail });
    }
    return { ok: true, track: res.track, position: res.position, alreadyQueued: res.alreadyQueued };
  });

  /**
   * Telegram Bot Webhook — inline search + chat commands.
   * Telegram cannot reach this server directly from Iran (its webhook deliveries
   * get "Connection refused"), so the webhook URL goes through the Cloudflare
   * Worker: https://gw.rpg.biz.id/tg-hook -> here. Two paths share one handler:
   * the user-facing bot (resolveBotToken) and the ops bot (adminBotToken).
   */
  const mainKeyboard = (origin: string) => ({
    inline_keyboard: [
      [{ text: '🔎 وب‌سایت کانژه', url: origin }],
      [{ text: '👤 پروفایل و اتصال حساب', url: `${origin}/profile` }],
    ],
  });

  async function webhookSecretOk(req: { headers: Record<string, string | string[] | undefined> }, reply: FastifyReply): Promise<boolean> {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (!secret) {
      // An unset secret used to mean "open to the world": anyone could POST forged
      // updates and drive bot replies / catalogue searches. Refuse in production;
      // local development keeps working without configuration.
      if (process.env.NODE_ENV === 'production') {
        reply.code(403).send({ error: 'webhook secret not configured' });
        return false;
      }
      return true;
    }
    if (req.headers['x-telegram-bot-api-secret-token'] !== secret) {
      reply.code(403).send({ error: 'forbidden' });
      return false;
    }
    return true;
  }

  const settingsText = (p: { recap: boolean }) =>
    `⚙️ تنظیمات اعلان‌های این چت\n\n• گزارش ماهانه (خلاصه‌ی شنیدن‌های ماه): ${p.recap ? 'روشن 🔔' : 'خاموش 🔕'}\n\nکد بازیابی رمز همیشه فرستاده می‌شود.`;
  const settingsKeyboard = (p: { recap: boolean }) => ({
    inline_keyboard: [[{ text: p.recap ? '🔕 خاموش کردن گزارش ماهانه' : '🔔 روشن کردن گزارش ماهانه', callback_data: 'settings:recap' }]],
  });
  const escHtml = (v: string) => v.replace(/[<>&]/g, '');
  // Persistent reply-keyboard menu: every feature is one tap away, no memorising
  // slash commands. Labels map back to commands in the message handler.
  const BTN_MAP: Record<string, string> = {
    '🔎 جست‌وجو': '/search',
    '🔥 داغ‌ترین‌ها': '/hot',
    '🆕 تازه‌ها': '/new',
    '🎲 آهنگ تصادفی': '/random',
    '👤 پروفایل': '/profile',
    '⚙️ تنظیمات': '/settings',
    '📱 اپلیکیشن': '/app',
    '🛠 پشتیبانی': '/support',
    '📚 پلی‌لیست‌ها': '/playlists',
    '📊 وضعیت': '/status',
  };
  const mainMenuKeyboard = (origin: string) => ({
    keyboard: [
      [{ text: '🔎 جست‌وجو' }, { text: '🔥 داغ‌ترین‌ها' }],
      [{ text: '🆕 تازه‌ها' }, { text: '🎲 آهنگ تصادفی' }],
      [{ text: '👤 پروفایل' }, { text: '⚙️ تنظیمات' }],
      [{ text: '📱 اپلیکیشن' }, { text: '🛠 پشتیبانی' }],
      [{ text: '📚 پلی‌لیست‌ها' }, { text: '📊 وضعیت' }],
      [{ text: '🎧 باز کردن کانژه (مینی‌اپ)', web_app: { url: `${origin}/` } }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  });
  const awaitKey = (chatId: string | number) => `botAwait.telegram.${chatId}`;
  const getAwait = async (chatId: string | number): Promise<string> => {
    const row = await prisma.config.findUnique({ where: { key: awaitKey(chatId) } }).catch(() => null);
    return row?.value ?? '';
  };
  const setAwait = async (chatId: string | number, v: string): Promise<void> => {
    await prisma.config.upsert({ where: { key: awaitKey(chatId) }, create: { key: awaitKey(chatId), value: v }, update: { value: v } }).catch(() => undefined);
  };
  const adminKeyboard = { inline_keyboard: [[{ text: '📊 بروزرسانی وضعیت', callback_data: 'adm:status' }, { text: '⏳ در انتظار', callback_data: 'adm:pending' }], [{ text: '📮 پست فوری کانال', callback_data: 'adm:postnow' }, { text: '📌 پین آرشیو هات', callback_data: 'adm:pin' }]] };
  /** Send a track as a playable audio message; returns false when Telegram rejects it. */
  const sendTrackAudio = async (chatId: string | number, botToken: string, origin: string, t: { id: string; slug?: string | null; title: string; artistName: string; coverUrl?: string | null; streamUrl: string; duration?: number | null }) => {
    const ok = await sendTelegramAudio(chatId, t.streamUrl, {
      token: botToken,
      title: t.title,
      performer: t.artistName,
      caption: `🎵 <b>${escHtml(t.title)}</b>\n🎤 ${escHtml(t.artistName)}\n\n🎧 <a href="${trackLink(origin, t)}">پخش در رادیو کانژه</a>`,
      duration: t.duration ?? undefined,
      thumbnail: t.coverUrl ?? undefined,
      replyMarkup: { inline_keyboard: [[{ text: '▶️ پخش در کانژه', url: trackLink(origin, t) }], [{ text: '📤 اشتراک‌گذاری', switch_inline_query: t.artistName }]] },
    });
    return ok;
  };
  const trackLink = (origin: string, t: { id: string; slug?: string | null }) => `${origin}/track/${encodeURIComponent(t.slug || t.id)}`;
  const fmtTrackLine = (origin: string, i: number, t: { id: string; slug?: string | null; title: string; artistName: string }) =>
    `${i + 1}. <b>${escHtml(t.title)}</b> — ${escHtml(t.artistName)}\n🔗 ${trackLink(origin, t)}`;
  const randomKeyboard = (origin: string, shareQuery?: string) => ({
    inline_keyboard: [
      [{ text: '🎲 یکی دیگه', callback_data: 'random:again' }],
      ...(shareQuery ? [[{ text: '📤 اشتراک‌گذاری', switch_inline_query: shareQuery }]] : []),
      [{ text: '🔎 وب‌سایت کانژه', url: origin }],
    ],
  });
  async function sendRandomTrack(chatId: string | number, botToken: string, origin: string): Promise<void> {
    const rows = await prisma.$queryRaw<Array<{ id: string; slug: string | null; title: string; artistName: string }>>`
      SELECT id, slug, title, "artistName" FROM "Track" WHERE "hiddenFromPublic" = false ORDER BY random() LIMIT 1
    `.catch(() => []);
    const t = rows[0];
    if (!t) {
      await sendTelegramMessage(chatId, 'فعلاً آهنگی برای پیشنهاد نیست.', { token: botToken, parseMode: 'none' });
      return;
    }
    await sendTelegramMessage(chatId, `🎲 <b>${escHtml(t.title)}</b>\n🎤 ${escHtml(t.artistName)}\n\n🎧 <a href="${trackLink(origin, t)}">پخش در رادیو کانژه</a>`, {
      token: botToken,
      replyMarkup: randomKeyboard(origin, t.artistName),
    });
  }

  async function handleTelegramUpdate(req: { body?: unknown }, botToken: string): Promise<unknown> {
    const update = (req.body ?? {}) as {
      inline_query?: { id?: string; query?: string };
      callback_query?: { id?: string; data?: string; message?: { chat?: { id?: number | string } } };
      message?: { chat?: { id?: number | string }; text?: string };
    };
    const origin = (process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/$/, '');

    const inlineId = update.inline_query?.id;
    if (inlineId) {
      const q = (update.inline_query?.query ?? '').trim();
      const tracks = await prisma.track.findMany({
        where: {
          hiddenFromPublic: false,
          ...(q
            ? {
                OR: [
                  { title: { contains: q, mode: 'insensitive' } },
                  { artistName: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { id: true, slug: true, title: true, artistName: true, coverUrl: true, streamUrl: true, duration: true },
      });
      // Playable audio results first (Telegram renders a player), then article links.
      const audioResults = tracks.slice(0, 6).filter((t) => /^https?:\/\//.test(t.streamUrl ?? '')).map((t) => ({
        type: 'audio',
        id: `a-${t.id}`,
        audio_url: t.streamUrl,
        title: t.title,
        performer: t.artistName,
        ...(t.duration && t.duration > 0 ? { audio_duration: t.duration } : {}),
        ...(t.coverUrl && /^https?:\/\//.test(t.coverUrl) ? { thumb_url: t.coverUrl } : {}),
      }));
      const articleResults = tracks.map((t) => {
        const trackUrl = `${origin}/track/${encodeURIComponent(t.slug || t.id)}`;
        return {
          type: 'article',
          id: t.id,
          title: t.title,
          description: t.artistName,
          ...(t.coverUrl && t.coverUrl.startsWith('http') ? { thumbnail_url: t.coverUrl } : {}),
          input_message_content: {
            message_text: `🎵 <b>${t.title.replace(/[<>&]/g, '')}</b>\n🎤 ${t.artistName.replace(/[<>&]/g, '')}\n\n🔗 <a href="${trackUrl}">پخش در رادیو کانژه</a>`,
            parse_mode: 'HTML',
          },
        };
      });
      const results = [...audioResults, ...articleResults].slice(0, 20);
      await fetch(`${telegramApiBase()}/bot${botToken}/answerInlineQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inline_query_id: inlineId, results, cache_time: 60 }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
      return { ok: true };
    }

    const cb = update.callback_query;
    if (cb?.id) {
      await fetch(`${telegramApiBase()}/bot${botToken}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callback_query_id: cb.id }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
      const cbChat = cb.message?.chat?.id;
      if (cbChat !== undefined && (cb.data === 'random' || cb.data === 'random:again')) {
        await sendRandomTrack(cbChat, botToken, origin);
      }
      if (cbChat !== undefined && cb.data === 'settings:recap') {
        const cur = await getChatPrefs('telegram', cbChat);
        const next = await setChatPref('telegram', cbChat, { recap: !cur.recap });
        await sendTelegramMessage(cbChat, settingsText(next), { token: botToken, parseMode: 'none', replyMarkup: settingsKeyboard(next) });
      }
      if (cbChat !== undefined && cb.data === 'support:new') {
        await sendTelegramMessage(cbChat, '✉️ پیامت را در یک پیام بعد از دستور /support بنویس، مثلاً:\n/support سلام، آهنگ X پخش نمی‌شود', { token: botToken, parseMode: 'none' });
      }
      if (cbChat !== undefined && cb.data === 'profile:editname') {
        await setAwait(cbChat, 'editname');
        await sendTelegramMessage(cbChat, '✏️ نام نمایشی جدیدت را در یک پیام بعدی بنویس (۲ تا ۴۰ کاراکتر).', { token: botToken, parseMode: 'none' });
      }
      if (cbChat !== undefined && cb.data === 'profile:unlink') {
        await prisma.telegramLink.deleteMany({ where: { chatId: String(cbChat) } }).catch(() => undefined);
        await sendTelegramMessage(cbChat, '🔓 این چت از حساب شما جدا شد. برای اتصال دوباره: /linktoken', { token: botToken, parseMode: 'none' });
      }
      if (cbChat !== undefined && cb.data === 'profile:refresh') {
        await sendTelegramMessage(cbChat, 'برای دیدن پروفایل دکمه‌ی «👤 پروفایل» را بزن.', { token: botToken, parseMode: 'none' });
      }
      if (cbChat !== undefined && cb.data?.startsWith('adm:')) {
        const isAdm = await isAdminChat('telegram', cbChat);
        if (!isAdm) {
          await sendTelegramMessage(cbChat, 'این دکمه فقط برای ادمین است.', { token: botToken, parseMode: 'none' });
        } else if (cb.data === 'adm:status') {
          await sendTelegramMessage(cbChat, await statusReport(), { token: botToken, parseMode: 'none', replyMarkup: adminKeyboard });
        } else if (cb.data === 'adm:pending') {
          await sendTelegramMessage(cbChat, await pendingReport(), { token: botToken, parseMode: 'none', replyMarkup: adminKeyboard });
        } else if (cb.data === 'adm:postnow') {
          const r = await postNextChannelTrack(new Date(), { force: true }).catch(() => ({ posted: false }));
          await sendTelegramMessage(cbChat, r.posted ? '📮 پست فوری کانال ارسال شد.' : 'پستی ارسال نشد (کانال تنظیم نشده یا تلگرام نپذیرفت).', { token: botToken, parseMode: 'none' });
        } else if (cb.data === 'adm:pin') {
          const r = await postPinnedChannelIndex();
          await sendTelegramMessage(cbChat, `📌 آرشیو هات — تلگرام ${r.tg ? '✅' : '❌'} · بله ${r.bale ? '✅' : '❌'}`, { token: botToken, parseMode: 'none' });
        }
      }
      return { ok: true };
    }

    const chatId = update.message?.chat?.id;
    const rawText = update.message?.text;
    let text = rawText;
    let parsed = parseCommand(text);
    if (chatId !== undefined && typeof rawText === 'string') {
      const trimmed = rawText.trim();
      // Pending prompts (a name edit or a search started from a button).
      const awaiting = await getAwait(chatId);
      if (awaiting === 'editname' && trimmed && !trimmed.startsWith('/')) {
        await setAwait(chatId, '');
        const name = trimmed.slice(0, 40);
        const link = await prisma.telegramLink.findUnique({ where: { chatId: String(chatId) }, select: { userId: true } }).catch(() => null);
        if (!link) {
          await sendTelegramMessage(chatId, 'حساب شما به این چت متصل نیست؛ ابتدا /linktoken.', { token: botToken, parseMode: 'none' });
        } else if (name.length < 2) {
          await sendTelegramMessage(chatId, 'نام نمایشی باید حداقل ۲ کاراکتر باشد. دوباره دکمه‌ی ویرایش را بزن.', { token: botToken, parseMode: 'none' });
        } else {
          await prisma.user.update({ where: { id: link.userId }, data: { displayName: name } }).catch(() => undefined);
          await sendTelegramMessage(chatId, `✅ نام نمایشی به «${escHtml(name)}» تغییر کرد.`, { token: botToken });
        }
        return { ok: true };
      }
      if (awaiting === 'search' && trimmed && !trimmed.startsWith('/')) {
        await setAwait(chatId, '');
        parsed = { command: 'search', args: trimmed } as typeof parsed;
        text = `/search ${trimmed}`;
      } else if (trimmed === '🔎 جست‌وجو') {
        await setAwait(chatId, 'search');
        await sendTelegramMessage(chatId, '🔎 نام آهنگ یا خواننده را در پیام بعدی بنویس.', { token: botToken, parseMode: 'none' });
        return { ok: true };
      } else if (BTN_MAP[trimmed]) {
        text = BTN_MAP[trimmed];
        parsed = parseCommand(text);
      }
      // Deep links: t.me/<bot>?start=app arrives as "/start app" — run /app
      // (same for support/new/hot/random/playlists/settings/profile/id).
      if (parsed?.command === 'start' && parsed.args) {
        const target = parsed.args.split(/\s+/)[0].toLowerCase();
        const allowed = ['app', 'support', 'new', 'hot', 'random', 'playlists', 'settings', 'profile', 'id'];
        if (allowed.includes(target)) parsed = { command: target as typeof parsed.command, args: '' };
      }
    }
    if (chatId !== undefined && parsed) {
      let replyText = '';
      let keyboard: unknown;
      if (parsed.command === 'start') {
        replyText = `به ربات رسمی <b>رادیو کانژه</b> خوش آمدید! 🎧\n\n• در هر چت بنویسید: <code>@${(process.env.TELEGRAM_BOT_USERNAME || 'kanzhebot').replace(/^@/, '')} نام آهنگ</code>\n• یا همین‌جا: <code>/search نام آهنگ</code>\n• اتصال این چت به حساب سایت: <code>/linktoken</code> و سپس وارد کردن توکن در پروفایل\n• فراموشی رمز: در صفحه ورود «بازیابی رمز» را بزنید؛ کد همین‌جا می‌آید.\n• دریافت اپلیکیشن: /app — پشتیبانی: /support — تازه‌ها: /new — تصادفی: /random\n• دستورها: /help\n\nورود به سایت: ${origin}`;
        keyboard = mainMenuKeyboard(origin);
      } else if (parsed.command === 'help') {
        replyText = `<b>دستورهای ربات</b>\n/start — خوش‌آمد و دکمه‌ها\n/search &lt;نام آهنگ یا خواننده&gt; — جست‌وجو\n/artist &lt;نام خواننده&gt; — آهنگ‌های یک خواننده\n/new — تازه‌ترین آهنگ‌ها\n/random — یک آهنگ تصادفی\n/hot — داغ‌ترین‌های کانژه\n/app — دریافت اپلیکیشن\n/support — پشتیبانی\n/playlists — پلی‌لیست‌ها\n/settings — تنظیم اعلان‌ها\n/site — وب‌سایت کانژه\n/linktoken — گرفتن توکن اتصال این چت به حساب\n/unlink — جدا کردن این چت از حساب\n/id — نمایش شناسه‌ی این چت\n/help — همین راهنما`;
        keyboard = mainKeyboard(origin);
      } else if (parsed.command === 'id') {
        replyText = `شناسه‌ی این چت: <code>${chatId}</code>`;
      } else if (parsed.command === 'app') {
        const rel = await readPublishedRelease().catch(() => null);
        const main = rel?.apkUrl ?? `${origin}/downloads/jamio-mobile-universal.apk`;
        const universal = rel?.apkUrlUniversal && rel.apkUrlUniversal !== main ? rel.apkUrlUniversal : null;
        const rows: Array<Array<{ text: string; url: string }>> = [[{ text: '⬇️ لینک دانلود نسخه‌ی arm64', url: main }]];
        if (universal) rows.push([{ text: '⬇️ لینک دانلود نسخه‌ی universal', url: universal }]);
        rows.push([{ text: '📱 وب اپلیکیشن (PWA)', url: `https://m.kanzhe.ir/` }]);
        // Send the APK file itself (arm64 split) when it is on disk and within
        // Telegram's 50 MB bot upload limit; the links follow as a message.
        let sentFile = false;
        if (rel?.apkUrl) {
          try {
            const fileName = decodeURIComponent(rel.apkUrl.split('/').pop() || '');
            // The release.json lives next to the APKs in production
            // (APP_RELEASE_FILE=/media/release.json may point at a copy), so look
            // in its directory first and fall back to the mounted downloads dir.
            const dirs = [path.dirname(process.env.APP_RELEASE_FILE || '/music/downloads/release.json'), '/music/downloads'];
            let filePath = '';
            let size = 0;
            for (const dir of dirs) {
              const candidate = path.join(dir, fileName);
              const st = await stat(candidate).catch(() => null);
              if (st?.isFile() && st.size > 0) {
                filePath = candidate;
                size = st.size;
                break;
              }
            }
            if (fileName && filePath && size <= 49 * 1024 * 1024) {
              sentFile = await sendTelegramDocument(chatId, filePath, fileName, {
                token: botToken,
                mime: 'application/vnd.android.package-archive',
                caption: `<b>📱 اپلیکیشن کانژه</b>${rel.versionName ? ` — نسخه ${escHtml(rel.versionName)}` : ''}\nاندروید (arm64) — همین‌جا قابل نصب`,
              }).catch(() => false);
            }
          } catch { sentFile = false; }
        }
        replyText = `${sentFile ? '✅ فایل اپلیکیشن بالا ارسال شد.\n' : ''}<b>📱 اپلیکیشن کانژه</b>${rel?.versionName ? ` — نسخه ${escHtml(rel.versionName)}` : ''}\nلینک‌های دانلود:\n• arm64: ${main}${universal ? `\n• universal: ${universal}` : ''}\n\niOS: از وب نسخه‌ی موبایل استفاده کنید: https://m.kanzhe.ir/`;
        keyboard = { inline_keyboard: rows };
      } else if (parsed.command === 'support') {
        if (parsed.args) {
          const ticket = await createSupportTicket('telegram', chatId, parsed.args);
          replyText = `✅ پیام شما برای پشتیبانی ثبت شد (شماره: <code>${escHtml(ticket.id.slice(0, 8))}</code>).\nبه‌زودی همین‌جا یا با ایمیل پاسخ می‌دهیم.`;
        } else {
          replyText = `<b>🛠 پشتیبانی کانژه</b>\nبرای ثبت پیام همین‌جا بنویس:\n<code>/support متن پیامت</code>\n\n📧 ایمیل: <a href="mailto:support@kanzhe.ir">support@kanzhe.ir</a>\n📝 ثبت درخواست در سایت: ${origin}/requests\n\nپیام‌ها معمولاً تا ۲۴ ساعت پاسخ داده می‌شوند.`;
          keyboard = { inline_keyboard: [[{ text: '📝 ثبت درخواست', url: `${origin}/requests` }, { text: '📧 ایمیل پشتیبانی', url: 'mailto:support@kanzhe.ir' }]] };
        }
      } else if (parsed.command === 'hot') {
        const hot = await prisma.playEvent.groupBy({
          by: ['trackId'],
          _count: { _all: true },
          orderBy: { _count: { trackId: 'desc' } },
          take: 5,
        }).catch(() => [] as Array<{ trackId: string; _count: { _all: number } }>);
        const ids = hot.map((h) => h.trackId);
        const rows = ids.length > 0
          ? await prisma.track.findMany({ where: { id: { in: ids }, hiddenFromPublic: false }, select: { id: true, slug: true, title: true, artistName: true, coverUrl: true, streamUrl: true, duration: true } })
          : [];
        const ordered = ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean) as typeof rows;
        const list = ordered.length > 0 ? ordered : await prisma.track.findMany({ where: { hiddenFromPublic: false }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, slug: true, title: true, artistName: true, coverUrl: true, streamUrl: true, duration: true } });
        if (list.length === 0) {
          replyText = 'فعلاً آهنگی ثبت نشده است.';
        } else {
          const topHit = list[0]!;
          const audioSent = topHit.streamUrl ? await sendTrackAudio(chatId, botToken, origin, topHit).catch(() => false) : false;
          replyText = `🔥 <b>داغ‌ترین‌های کانژه</b>\n\n${list.map((t, i) => fmtTrackLine(origin, i, t)).join('\n\n')}`;
          if (audioSent) replyText = `🎵 <b>${escHtml(topHit.title)}</b> — ${escHtml(topHit.artistName)} ↑ (قابل پخش در تلگرام)\n\n` + replyText;
        }
      } else if (parsed.command === 'channelpin') {
        if (!(await isAdminChat('telegram', chatId))) {
          replyText = 'این دستور فقط برای ادمین است.';
        } else {
          const res = await postPinnedChannelIndex();
          replyText = `📌 پست آرشیو هات: تلگرام ${res.tg ? '✅' : '❌'} · بله ${res.bale ? '✅' : '❌'}`;
        }
      } else if (parsed.command === 'profile') {
        const link = await prisma.telegramLink.findUnique({ where: { chatId: String(chatId) }, select: { userId: true } }).catch(() => null);
        if (!link) {
          replyText = `👤 حساب شما هنوز به این چت متصل نیست.\nدر ربات /linktoken را بزن و توکن را در پروفایل سایت (${origin}/profile) وارد کن.`;
        } else {
          const u = await prisma.user.findUnique({ where: { id: link.userId }, select: { displayName: true, username: true, email: true, phone: true, phoneVerifiedAt: true, role: true, createdAt: true } }).catch(() => null);
          if (!u) {
            replyText = 'حساب یافت نشد.';
          } else {
            replyText = `👤 <b>پروفایل شما</b>\n\nنام نمایشی: <b>${escHtml(u.displayName)}</b>\nنام کاربری: ${u.username ? '@' + escHtml(u.username) : '—'}\nایمیل: ${escHtml(u.email)}\nشماره: ${u.phone ? (u.phoneVerifiedAt ? '✅ ' : '') + escHtml(u.phone) : '— ثبت نشده'}\nنقش: ${escHtml(u.role)}\nعضویت: ${new Date(u.createdAt).toLocaleDateString('fa-IR')}`;
            keyboard = { inline_keyboard: [[{ text: '✏️ ویرایش نام نمایشی', callback_data: 'profile:editname' }, { text: '🔄 بروزرسانی', callback_data: 'profile:refresh' }], [{ text: '🔓 قطع اتصال این چت', callback_data: 'profile:unlink' }]] };
          }
        }
      } else if (parsed.command === 'editname') {
        await setAwait(chatId, 'editname');
        replyText = '✏️ نام نمایشی جدیدت را در پیام بعدی بنویس (۲ تا ۴۰ کاراکتر).';
      } else if (parsed.command === 'settings') {
        const prefs = await getChatPrefs('telegram', chatId);
        replyText = settingsText(prefs);
        keyboard = settingsKeyboard(prefs);
      } else if (parsed.command === 'status') {
        if (await isAdminChat('telegram', chatId)) {
          replyText = await statusReport();
          keyboard = adminKeyboard;
        } else replyText = 'این دستور فقط برای ادمین است.';
      } else if (parsed.command === 'pending') {
        if (await isAdminChat('telegram', chatId)) {
          replyText = await pendingReport();
          keyboard = adminKeyboard;
        } else replyText = 'این دستور فقط برای ادمین است.';
      } else if (parsed.command === 'playlists') {
        const lists = await listPublicPlaylists();
        replyText = lists.length > 0
          ? `🎧 <b>پلی‌لیست‌های کانژه</b>\n\n${lists.map((p, i) => `${i + 1}. ${escHtml(p.title)}\n🔗 ${origin}/playlist/${encodeURIComponent(p.id)}`).join('\n\n')}`
          : 'فعلاً پلی‌لیست عمومی ثبت نشده است.';
      } else if (parsed.command === 'site') {
        replyText = `🔎 رادیو کانژه: ${origin}`;
        keyboard = mainKeyboard(origin);
      } else if (parsed.command === 'new') {
        const fresh = await prisma.track.findMany({
          where: { hiddenFromPublic: false },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, slug: true, title: true, artistName: true },
        });
        replyText = fresh.length > 0
          ? `🆕 <b>تازه‌ترین آهنگ‌های کانژه</b>\n\n${fresh.map((t, i) => fmtTrackLine(origin, i, t)).join('\n\n')}`
          : 'فعلاً آهنگی ثبت نشده است.';
      } else if (parsed.command === 'random') {
        await sendRandomTrack(chatId, botToken, origin);
        return { ok: true };
      } else if (parsed.command === 'artist') {
        if (!parsed.args) {
          replyText = 'نام خواننده را بعد از <code>/artist</code> بنویسید.';
        } else {
          const hits = await prisma.track.findMany({
            where: { hiddenFromPublic: false, artistName: { contains: parsed.args, mode: 'insensitive' } },
            take: 5,
            orderBy: { createdAt: 'desc' },
            select: { id: true, slug: true, title: true, artistName: true },
          });
          replyText = hits.length > 0
            ? `🎤 <b>${escHtml(parsed.args)}</b>\n\n${hits.map((t, i) => fmtTrackLine(origin, i, t)).join('\n\n')}`
            : `آهنگی از «${escHtml(parsed.args)}» پیدا نشد.`;
        }
      } else if (parsed.command === 'linktoken') {
        // The token embeds this chat id and is redeemable only from an
        // authenticated website session; no chat id is trusted on its own.
        try {
          const token = createChatLinkToken(String(chatId));
          replyText = `توکن اتصال این چت (اعتبار محدود):\n<code>${token.replace(/[<>&]/g, '')}</code>\n\nآن را در سایت، بخش پروفایل ← اتصال تلگرام وارد کنید.`;
        } catch {
          replyText = 'ساخت توکن اتصال در حال حاضر ممکن نیست؛ لطفاً بعداً تلاش کنید.';
        }
      } else if (parsed.command === 'unlink') {
        try {
          const removed = await prisma.telegramLink.deleteMany({ where: { chatId: String(chatId) } });
          replyText = removed.count > 0 ? 'این چت از حساب شما جدا شد. ✅' : 'این چت به هیچ حسابی متصل نیست.';
        } catch {
          replyText = 'جداسازی چت ناموفق بود؛ لطفاً بعداً تلاش کنید.';
        }
      } else if (parsed.command === 'link') {
        replyText = 'برای اتصال چت به حساب، ابتدا <code>/linktoken</code> را بزنید و توکن را در پروفایل سایت وارد کنید.';
      } else if (parsed.command === 'search') {
        if (!parsed.args) {
          replyText = 'نام آهنگ یا خواننده را بعد از <code>/search</code> بنویسید.';
        } else {
          const hits = await prisma.track.findMany({
            where: {
              hiddenFromPublic: false,
              OR: [
                { title: { contains: parsed.args, mode: 'insensitive' } },
                { artistName: { contains: parsed.args, mode: 'insensitive' } },
              ],
            },
            take: 5,
            orderBy: { createdAt: 'desc' },
            select: { id: true, slug: true, title: true, artistName: true, coverUrl: true, streamUrl: true, duration: true },
          });
          if (hits.length === 0) {
            replyText = `نتیجه‌ای برای «${escHtml(parsed.args)}» پیدا نشد.`;
          } else {
            // Send the top hit as a playable audio message (Telegram fetches the
            // CDN URL), then list the remaining hits with links.
            const top = hits[0]!;
            const audioSent = top.streamUrl ? await sendTrackAudio(chatId, botToken, origin, top).catch(() => false) : false;
            const rest = audioSent ? hits.slice(1) : hits;
            if (rest.length === 0) return { ok: true };
            replyText = rest.map((t, i) => fmtTrackLine(origin, audioSent ? i + 1 : i, t)).join('\n\n');
            if (audioSent) replyText = `🎵 <b>${escHtml(top.title)}</b> — ${escHtml(top.artistName)} ↑ (قابل پخش در تلگرام)\n\n` + replyText;
          }
        }
      }
      if (replyText) await sendTelegramMessage(chatId, replyText, { token: botToken, replyMarkup: keyboard });
    } else if (chatId !== undefined && typeof text === 'string' && text.trim().startsWith('/')) {
      // Unknown command: answer once instead of leaving the chat silent.
      await sendTelegramMessage(chatId, 'دستور ناشناخته است. برای دیدن دستورها /help را بزنید.', { token: botToken, parseMode: 'none' });
    } else if (chatId !== undefined && typeof text === 'string' && text.trim()) {
      // Plain text: treat it as a search shortcut instead of ignoring the user.
      const q = text.trim().slice(0, 60);
      const botUser = (process.env.TELEGRAM_BOT_USERNAME || 'kanzhebot').replace(/^@/, '');
      await sendTelegramMessage(
        chatId,
        `برای جست‌وجو بنویسید:\n<code>/search ${escHtml(q)}</code>\n\nیا در هر چت: <code>@${botUser} ${escHtml(q)}</code>\n📱 /app · 🛠 /support · 📖 /help`,
        { token: botToken },
      );
    }
    return { ok: true };
  }

  app.post('/api/v1/telegram/webhook', async (req, reply) => {
    if (!(await webhookSecretOk(req, reply))) return;
    const tok = await resolveBotToken();
    if (!tok) return { ok: true };
    return handleTelegramUpdate(req, tok);
  });

  /**
   * Telegram Mini App auto-login: validates the WebApp initData HMAC
   * (HMAC-SHA256 of the sorted data-check-string keyed by
   * HMAC_SHA256("WebAppData", bot_token)) and, when the Telegram account is
   * linked to a kanzhe user, returns a normal session token.
   */
  app.post('/api/v1/auth/telegram-webapp', async (req, reply) => {
    const { initData } = (req.body ?? {}) as { initData?: unknown };
    if (typeof initData !== 'string' || !initData.trim()) return reply.code(400).send({ error: 'initData لازم است' });
    const botToken = await resolveBotToken();
    if (!botToken) return reply.code(503).send({ error: 'ربات تلگرام تنظیم نشده است' });
    const params = new URLSearchParams(initData);
    const hash = params.get('hash') ?? '';
    params.delete('hash');
    const checkString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const expected = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');
    if (!hash || expected.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(hash))) {
      return reply.code(403).send({ error: 'امضای initData نامعتبر است' });
    }
    const authDate = Number(params.get('auth_date') ?? 0);
    if (!Number.isFinite(authDate) || Date.now() / 1000 - authDate > 86400) {
      return reply.code(403).send({ error: 'initData منقضی شده است — مینی‌اپ را دوباره باز کنید' });
    }
    let tgUser: { id?: number } = {};
    try { tgUser = JSON.parse(params.get('user') ?? '{}') as { id?: number }; } catch { tgUser = {}; }
    if (!tgUser.id) return reply.code(400).send({ error: 'کاربر تلگرام در initData نیست' });
    const link = await prisma.telegramLink.findUnique({ where: { chatId: String(tgUser.id) }, select: { userId: true } }).catch(() => null);
    if (!link) return reply.code(404).send({ error: 'حساب تلگرام شما به حسابی در کانژه متصل نیست؛ ابتدا در ربات /linktoken را بزنید' });
    const session = await createSession(link.userId);
    return { ok: true, token: session.token, expiresAt: session.expiresAt.getTime() };
  });

  /** Same handler for the ops/admin bot (TELEGRAM_ADMIN_BOT_TOKEN). */
  app.post('/api/v1/telegram/admin-webhook', async (req, reply) => {
    if (!(await webhookSecretOk(req, reply))) return;
    const tok = adminBotToken();
    if (!tok) return { ok: true };
    return handleTelegramUpdate(req, tok);
  });
}
