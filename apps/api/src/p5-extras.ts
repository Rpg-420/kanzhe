/** P5 sharing extras: playlist M3U/XSPF export and oEmbed for track/playlist/album. */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';

const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export async function registerP5ExtrasRoutes(app: FastifyInstance): Promise<void> {
  /** oEmbed endpoint for track / playlist / album share URLs. */
  app.get('/api/v1/oembed', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const raw = (q.url || '').trim();
    if (!raw) return reply.code(400).send({ error: 'url لازم است.' });
    let url: URL;
    try { url = new URL(raw); } catch { return reply.code(400).send({ error: 'url نامعتبر است.' }); }
    const base = (process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '');
    const parts = url.pathname.split('/').filter(Boolean);
    const maxw = Math.max(200, Math.min(Number(q.maxwidth) || 480, 960));
    const maxh = Math.max(150, Math.min(Number(q.maxheight) || 270, 720));
    const frame = (src: string, title: string) => ({
      version: '1.0', type: 'rich', provider_name: 'Kanzhe Radio', provider_url: base,
      title, width: maxw, height: maxh,
      html: `<iframe width="${maxw}" height="${maxh}" src="${escXml(base + src)}" title="${escXml(title)}" frameborder="0" allow="autoplay; encrypted-media" allowfullscreen></iframe>`,
      thumbnail_url: `${base}/icon-512.png`,
    });
    // /track/:id or /embed/track/:id
    const trackIdx = parts.indexOf('track');
    if (trackIdx >= 0 && parts[trackIdx + 1] && parts[trackIdx - 1] !== 'embed') {
      const t = await prisma.track.findFirst({ where: { id: parts[trackIdx + 1], hiddenFromPublic: false }, select: { id: true, title: true, artistName: true, coverUrl: true } });
      if (!t) return reply.code(404).send({ error: 'not found' });
      return { ...frame(`/embed/track/${t.id}`, `${t.artistName} - ${t.title}`), author_name: t.artistName, thumbnail_url: t.coverUrl ?? `${base}/icon-512.png` };
    }
    if (trackIdx >= 0 && parts[trackIdx - 1] === 'embed' && parts[trackIdx + 1]) {
      const t = await prisma.track.findFirst({ where: { id: parts[trackIdx + 1], hiddenFromPublic: false }, select: { id: true, title: true, artistName: true, coverUrl: true } });
      if (!t) return reply.code(404).send({ error: 'not found' });
      return { ...frame(`/embed/track/${t.id}`, `${t.artistName} - ${t.title}`), author_name: t.artistName, thumbnail_url: t.coverUrl ?? `${base}/icon-512.png` };
    }
    if (parts[0] === 'playlist' && parts[1]) {
      const p = await prisma.playlist.findFirst({ where: { id: parts[1], isPublic: true }, select: { id: true, title: true } });
      if (!p) return reply.code(404).send({ error: 'not found' });
      return { ...frame(`/embed/playlist/${p.id}`, p.title), author_name: 'Kanzhe Radio' };
    }
    if (parts[0] === 'album') {
      const title = url.searchParams.get('title') || '';
      const artist = url.searchParams.get('artist') || '';
      if (!title) return reply.code(400).send({ error: 'album title لازم است.' });
      return { ...frame(`/embed/album?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`, `${artist ? `${artist} - ` : ''}${title}`), author_name: artist || 'Kanzhe Radio' };
    }
    return reply.code(404).send({ error: 'unsupported url' });
  });
}
