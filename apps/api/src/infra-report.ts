/**
 * Infrastructure health snapshot + daily admin digest.
 *
 * The platform spans several hosts now (Iran API/DB, the Altare sandbox running
 * the archive/metadata/audio workers, Cloudflare workers for relay/edge). A
 * silent stall in any of them used to be discovered only when someone noticed
 * missing covers or a stuck queue, so this module turns the database facts the
 * workers already write into:
 *   - GET /api/v1/admin/infra  → the admin panel snapshot
 *   - runInfraDigest()         → one Persian summary per day to the admin bot
 *     (Telegram + Bale ops chats), self-gated by Config.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { adminBotToken, telegramApiBase } from './telegram';
import { sendBaleMessage } from './bale';
import { why } from './lib';

export interface InfraSourceRow {
  source: string;
  total: number;
  archived: number;
  skipped: number;
  pending: number;
}

export interface InfraLinkHealth {
  at: string;
  checked: number;
  broken: number;
  samples?: Array<{ id: string; title?: string; url?: string }>;
}

export interface InfraSnapshot {
  at: string;
  tracks: { total: number; public: number; hidden: number; added24h: number };
  plays24h: number;
  sources: InfraSourceRow[];
  media: { objects: number; audio: number; covers: number; audioSize: string; coverSize: string };
  lastArchivedAt: string | null;
  linkHealth: InfraLinkHealth | null;
  zeroHitSearches7d: number;
  zeroHitDigest: string | null;
}

const DIGEST_SENT_KEY = 'infra.digest.sent';
const DIGEST_LAST_KEY = 'infra.digest.last';
const LINK_HEALTH_KEY = 'linkHealth.last';

async function readConfigValue(key: string): Promise<string | null> {
  const row = await prisma.config.findUnique({ where: { key } }).catch(() => null);
  return row?.value ?? null;
}

export async function collectInfraSnapshot(now = new Date()): Promise<InfraSnapshot> {
  const since24 = new Date(now.getTime() - 24 * 3600_000);
  const since7 = new Date(now.getTime() - 7 * 24 * 3600_000);
  const [bySource, media, lastObj, counts, plays24h, zeroHit7d, lhRaw, digestRaw] = await Promise.all([
    prisma.$queryRaw<InfraSourceRow[]>`
      SELECT "source",
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE "mediaObjectId" IS NOT NULL)::int AS archived,
        COUNT(*) FILTER (WHERE "mediaObjectId" IS NULL AND "archiveSkippedAt" IS NOT NULL)::int AS skipped,
        COUNT(*) FILTER (WHERE "mediaObjectId" IS NULL AND "archiveSkippedAt" IS NULL AND "hiddenFromPublic" = false AND "streamUrl" LIKE 'http%')::int AS pending
      FROM "Track" GROUP BY 1 ORDER BY total DESC LIMIT 12`,
    prisma.$queryRaw<Array<{ objects: number; audio: number; covers: number; audio_size: string; cover_size: string }>>`
      SELECT COUNT(*)::int AS objects,
        COUNT(*) FILTER (WHERE kind = 'audio')::int AS audio,
        COUNT(*) FILTER (WHERE kind = 'cover')::int AS covers,
        pg_size_pretty(COALESCE(SUM("sizeBytes") FILTER (WHERE kind = 'audio'), 0)) AS audio_size,
        pg_size_pretty(COALESCE(SUM("sizeBytes") FILTER (WHERE kind = 'cover'), 0)) AS cover_size
      FROM "MediaObject"`,
    prisma.mediaObject.findFirst({ where: { kind: 'audio' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }).catch(() => null),
    Promise.all([
      prisma.track.count(),
      prisma.track.count({ where: { hiddenFromPublic: false } }),
      prisma.track.count({ where: { hiddenFromPublic: true } }),
      prisma.track.count({ where: { createdAt: { gte: since24 } } }),
    ]),
    prisma.playEvent.count({ where: { playedAt: { gte: since24 } } }).catch(() => 0),
    prisma.searchQuery.count({ where: { resultCount: 0, createdAt: { gte: since7 } } }).catch(() => 0),
    readConfigValue(LINK_HEALTH_KEY),
    readConfigValue('search.digest.text'),
  ]);
  let linkHealth: InfraLinkHealth | null = null;
  if (lhRaw) {
    try { linkHealth = JSON.parse(lhRaw) as InfraLinkHealth; } catch { linkHealth = null; }
  }
  const m = media[0];
  return {
    at: now.toISOString(),
    tracks: { total: counts[0], public: counts[1], hidden: counts[2], added24h: counts[3] },
    plays24h,
    sources: bySource,
    media: {
      objects: m?.objects ?? 0,
      audio: m?.audio ?? 0,
      covers: m?.covers ?? 0,
      audioSize: m?.audio_size ?? '0 bytes',
      coverSize: m?.cover_size ?? '0 bytes',
    },
    lastArchivedAt: lastObj?.createdAt ? lastObj.createdAt.toISOString() : null,
    linkHealth,
    zeroHitSearches7d: zeroHit7d,
    zeroHitDigest: digestRaw,
  };
}

const faNum = (n: number): string => n.toLocaleString('fa-IR');

export function infraDigestText(s: InfraSnapshot): string {
  const lines: string[] = [];
  lines.push('🩺 <b>گزارش زیرساخت کانژه</b>');
  lines.push(`📚 کاتالوگ: ${faNum(s.tracks.total)} ترک (عمومی ${faNum(s.tracks.public)} · مخفی ${faNum(s.tracks.hidden)})`);
  lines.push(`🆕 ۲۴ ساعت اخیر: +${faNum(s.tracks.added24h)} ترک · ▶️ ${faNum(s.plays24h)} پخش`);
  lines.push(`🗄 آرشیو: ${faNum(s.media.audio)} فایل صوتی (${s.media.audioSize}) · ${faNum(s.media.covers)} کاور (${s.media.coverSize})`);
  const withQueue = s.sources.filter((r) => r.archived > 0 || r.pending > 0 || r.skipped > 0).slice(0, 6);
  if (withQueue.length > 0) {
    lines.push('⏳ صف آرشیو بر اساس منبع:');
    for (const r of withQueue) {
      lines.push(`   • ${r.source}: مانده ${faNum(r.pending)} · آرشیو ${faNum(r.archived)} · ردشده ${faNum(r.skipped)}`);
    }
  }
  if (s.lastArchivedAt) {
    const mins = Math.max(0, Math.round((Date.now() - new Date(s.lastArchivedAt).getTime()) / 60000));
    const age = mins < 120 ? `${mins} دقیقه پیش` : mins < 2880 ? `${Math.round(mins / 60)} ساعت پیش` : `${Math.round(mins / 1440)} روز پیش`;
    lines.push(`🕒 آخرین آرشیو موفق: ${age}`);
  } else {
    lines.push('🕒 آخرین آرشیو موفق: ثبت نشده');
  }
  if (s.linkHealth) {
    lines.push(`🔗 سلامت لینک‌ها (${s.linkHealth.at.slice(0, 16).replace('T', ' ')}): ${faNum(s.linkHealth.checked)} بررسی · ${faNum(s.linkHealth.broken)} خراب`);
  } else {
    lines.push('🔗 سلامت لینک‌ها: هنوز گزارشی ثبت نشده');
  }
  lines.push(`🔎 جستجوی بی‌نتیجه (۷ روز): ${faNum(s.zeroHitSearches7d)}`);
  return lines.join('\n');
}

/** Send the daily digest to superadmin Telegram/Bale chats. Self-gated to once per day. */
export async function runInfraDigest(now = new Date()): Promise<{ sent: number; text: string; skipped: boolean }> {
  const today = now.toISOString().slice(0, 10);
  const last = await readConfigValue(DIGEST_SENT_KEY);
  if (last === today) return { sent: 0, text: '', skipped: true };
  let text = '';
  try {
    const snap = await collectInfraSnapshot(now);
    text = infraDigestText(snap);
    await prisma.config.upsert({ where: { key: DIGEST_LAST_KEY }, update: { value: JSON.stringify(snap) }, create: { key: DIGEST_LAST_KEY, value: JSON.stringify(snap) } }).catch(() => undefined);
    let sent = 0;
    const tgToken = adminBotToken();
    if (tgToken) {
      const links = await prisma.telegramLink.findMany({ where: { user: { role: 'superadmin' } }, select: { chatId: true }, take: 20 }).catch(() => []);
      const chats = new Set<string>(links.map((l) => l.chatId));
      for (const c of (process.env.TELEGRAM_ALERT_CHAT_ID ?? '').split(',').map((x) => x.trim()).filter(Boolean)) chats.add(c);
      for (const chatId of chats) {
        try {
          const res = await fetch(`${telegramApiBase()}/bot${tgToken}/sendMessage`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
            signal: AbortSignal.timeout(10_000),
          });
          if (res.ok) sent += 1;
        } catch { /* one dead chat must not stop the digest */ }
      }
    }
    const baleToken = (process.env.BALE_ADMIN_BOT_TOKEN || '').trim();
    if (baleToken) {
      const baleLinks = await prisma.baleLink.findMany({ where: { user: { role: 'superadmin' } }, select: { chatId: true }, take: 20 }).catch(() => []);
      const chats = new Set<string>([
        ...(process.env.BALE_ALERT_CHAT_ID ?? '').split(',').map((x) => x.trim()).filter(Boolean),
        ...baleLinks.map((l) => l.chatId),
      ]);
      const plain = text.replace(/<[^>]+>/g, '');
      for (const chatId of chats) {
        try { if (await sendBaleMessage(chatId, plain, { token: baleToken })) sent += 1; } catch { /* ignore */ }
      }
    }
    if (sent > 0) {
      await prisma.config.upsert({ where: { key: DIGEST_SENT_KEY }, update: { value: today }, create: { key: DIGEST_SENT_KEY, value: today } }).catch(() => undefined);
    }
    return { sent, text, skipped: sent === 0 };
  } catch (err) {
    console.warn('[infra] digest failed:', why(err));
    return { sent: 0, text, skipped: true };
  }
}

export async function registerInfraRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/admin/infra', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { ok: true, infra: await collectInfraSnapshot() };
  });
}
