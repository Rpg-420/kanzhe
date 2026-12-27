/**
 * Persian identity helpers: artist-name normalisation, alias resolution and
 * structured track-version parsing (original / remix / live / acoustic / demo).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq } from './audit';

/** Canonical comparison key for Persian/Latin names. */
export function normalizePersianName(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\u064A\u06CC]/g, 'ی') // Arabic yeh + Farsi yeh -> Farsi yeh
    .replace(/[\u0643\u06A9]/g, 'ک') // Arabic kaf + Farsi keheh -> Farsi keheh
    .replace(/[\u0629\u0647]/g, 'ه') // teh marbuta -> heh
    .replace(/[\u0623\u0625\u0622\u0671]/g, 'ا')
    .replace(/[\u064B-\u0652\u0640]/g, '') // diacritics + tatweel
    .replace(/\u200c/g, ' ') // ZWNJ -> space for matching
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export type VersionKind = 'original' | 'remix' | 'live' | 'acoustic' | 'demo' | 'cover' | 'instrumental' | 'extended';

const VERSION_PATTERNS: Array<{ kind: VersionKind; re: RegExp }> = [
  { kind: 'remix', re: /(?:\bremix\b|\brmx\b|ریمیکس|ریمکس)/i },
  { kind: 'live', re: /(?:\blive\b|لایو|اجرای زنده|زنده)/i },
  { kind: 'acoustic', re: /(?:\bacoustic\b|آکوستیک|آکوستیک)/i },
  { kind: 'demo', re: /(?:\bdemo\b|دمو)/i },
  { kind: 'cover', re: /(?:\bcover\b|کاور)/i },
  { kind: 'instrumental', re: /(?:\binstrumental\b|\bkaraoke\b|بی\s*کلام|بیکلام)/i },
  { kind: 'extended', re: /(?:\bextended\b|\bmix\b)/i },
];

const BRACKETS_RE = /\s*(?:\(([^)]*)\)|\[([^\]]*)\]|\{([^}]*)\})/g;

/** Parse a title into a base title + structured version markers. */
export function classifyVersion(rawTitle: string): { baseTitle: string; versionKind: VersionKind; featured: string[] } {
  const title = rawTitle.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const featured: string[] = [];
  let kind: VersionKind = 'original';
  // Inspect bracketed parts first for feat/remix markers, then the rest.
  let base = title.replace(BRACKETS_RE, (_m, a: string | undefined, b: string | undefined, c: string | undefined) => {
    const s = String(a ?? b ?? c ?? '').trim();
    const feat = /^(?:feat\.?|ft\.?|featuring|با\s+همکاری)\s*(.+)$/i.exec(s);
    if (feat) { featured.push(feat[1].trim()); return ''; }
    for (const p of VERSION_PATTERNS) if (p.re.test(s)) { kind = p.kind; return ''; }
    return ` (${s})`;
  });
  const featTail = /\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/i.exec(base);
  if (featTail) { featured.push(featTail[1].trim()); base = base.slice(0, featTail.index); }
  for (const p of VERSION_PATTERNS) if (p.re.test(base)) kind = p.kind;
  // Strip trailing version words from the base title for grouping.
  base = base
    .replace(/(?:\s*[-–—]\s*)?(?:\b(?:remix|rmx|live|acoustic|demo|cover|instrumental|karaoke|extended|mix)\b|ریمیکس|ریمکس|لایو|آکوستیک|دمو|کاور|بی\s*کلام|اجرای زنده)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s\-–—_.,]+$/g, '')
    .trim();
  if (!base) base = title;
  return { baseTitle: base, versionKind: kind, featured: [...new Set(featured)] };
}

function versionKey(title: string): string {
  return normalizePersianName(classifyVersion(title).baseTitle);
}

export async function registerPersianIdentityRoutes(app: FastifyInstance): Promise<void> {
  /** All versions of a track (same normalized base title + same artist). */
  app.get('/api/v1/tracks/:id/versions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true, title: true, artistName: true, albumTitle: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const baseKey = versionKey(track.title);
    const siblings = await prisma.track.findMany({
      where: { artistName: { equals: track.artistName, mode: 'insensitive' }, hiddenFromPublic: false },
      select: { id: true, title: true, artistName: true, albumTitle: true, duration: true, qualityBitrate: true, coverUrl: true, coverMediaObjectId: true, releaseYear: true },
      take: 5000,
    });
    const versions = siblings
      .filter((s) => versionKey(s.title) === baseKey)
      .map((s) => {
        const parsed = classifyVersion(s.title);
        return {
          id: s.id, title: s.title, baseTitle: parsed.baseTitle, versionKind: parsed.versionKind,
          featured: parsed.featured, album: s.albumTitle, duration: s.duration, bitrate: s.qualityBitrate,
          year: s.releaseYear, isCurrent: s.id === track.id,
        };
      })
      .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || a.versionKind.localeCompare(b.versionKind));
    return { trackId: track.id, baseTitle: classifyVersion(track.title).baseTitle, currentKind: classifyVersion(track.title).versionKind, versions };
  });

  /** Resolve an alias (or exact artist name) to the canonical artist. */
  app.get('/api/v1/artists/resolve', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const name = (q.name || '').trim();
    if (!name) return reply.code(400).send({ error: 'name لازم است.' });
    const normalized = normalizePersianName(name);
    const alias = await prisma.artistAlias.findFirst({
      where: { normalized },
      select: { alias: true, artist: { select: { id: true, name: true, slug: true } } },
    });
    if (alias) return { canonical: alias.artist, matchedAlias: alias.alias, normalized };
    const direct = await prisma.artist.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true, name: true, slug: true },
    });
    if (direct) return { canonical: direct, matchedAlias: null, normalized };
    return reply.code(404).send({ error: 'artist not found', normalized });
  });

  /** Public: aliases registered for an artist. */
  app.get('/api/v1/artists/:slug/aliases', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const artist = await prisma.artist.findUnique({ where: { slug }, select: { id: true, name: true, slug: true } });
    if (!artist) return reply.code(404).send({ error: 'not found' });
    const aliases = await prisma.artistAlias.findMany({ where: { artistId: artist.id }, orderBy: { createdAt: 'asc' }, select: { id: true, alias: true, normalized: true, createdAt: true } });
    return { artist, aliases };
  });

  async function requireAdmin(req: FastifyRequest) {
    return requirePermission(req, 'tracks', 'write');
  }

  /** Admin: add an alias to an artist. */
  app.post('/api/v1/admin/artists/:id/aliases', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { alias?: string };
    const alias = String(body.alias ?? '').trim().slice(0, 160);
    if (!alias) return reply.code(400).send({ error: 'alias لازم است.' });
    const artist = await prisma.artist.findUnique({ where: { id }, select: { id: true } });
    if (!artist) return reply.code(404).send({ error: 'not found' });
    const normalized = normalizePersianName(alias);
    const row = await prisma.artistAlias.upsert({
      where: { artistId_alias: { artistId: id, alias } },
      create: { artistId: id, alias, normalized },
      update: { normalized },
      select: { id: true, alias: true, normalized: true, createdAt: true },
    });
    await auditFromReq(req, 'artist.alias.add', { type: 'artist', id }, undefined, { aliasId: row.id, alias: row.alias });
    return reply.code(201).send({ alias: row });
  });

  /** Admin: remove an alias. */
  app.delete('/api/v1/admin/artists/:id/aliases/:aliasId', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id, aliasId } = req.params as { id: string; aliasId: string };
    const existing = await prisma.artistAlias.findFirst({
      where: { id: aliasId, artistId: id },
      select: { alias: true },
    });
    const r = await prisma.artistAlias.deleteMany({ where: { id: aliasId, artistId: id } });
    if (r.count === 0) return reply.code(404).send({ error: 'not found' });
    await auditFromReq(req, 'artist.alias.remove', { type: 'artist', id }, { aliasId, alias: existing?.alias ?? null });
    return { ok: true };
  });
}
