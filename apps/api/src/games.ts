/** Mini games on the real catalogue: lyric-guess quiz. */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';

const META_LINE = /(?:lyrics?\s+by|composer|arranger|producer|written\s+by|mixed\s+by|mastered|vocals?|copyright|all\s+rights|©|℗|https?:\/\/|www\.)/i;

function stripLrc(text: string): string[] {
  return text.split(/\r?\n/)
    .map((l) => l.replace(/^\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*/g, '').trim())
    .filter((l) => l.length >= 8 && !/^[[(]/.test(l) && !META_LINE.test(l) && /[\p{L}][\p{L}\p{N}\s'’.,!?؟،…-]{5,}/u.test(l));
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export async function registerGamesRoutes(app: FastifyInstance): Promise<void> {
  /** "این بیت از کدام آهنگ است؟" — questions drawn from synced lyrics. */
  app.get('/api/v1/games/lyric-quiz', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const count = Math.max(1, Math.min(Number(q.count) || 5, 10));
    const pool = await prisma.track.findMany({
      where: { hiddenFromPublic: false, syncedLyrics: { not: null } },
      select: { id: true, title: true, artistName: true, syncedLyrics: true },
      orderBy: { createdAt: 'desc' }, take: 300,
    });
    const valid = shuffle(pool).filter((t) => (t.syncedLyrics?.length ?? 0) > 40);
    const questions: Array<{ id: string; lyric: string; options: Array<{ id: string; title: string; artistName: string }>; correctId: string }> = [];
    for (const t of valid) {
      if (questions.length >= count) break;
      const lines = stripLrc(t.syncedLyrics ?? '').filter((l) => l.length >= 8);
      if (lines.length === 0) continue;
      const lyric = lines[Math.min(1, lines.length - 1)];
      if (lyric.length > 120) continue;
      const distractors = valid.filter((o) => o.id !== t.id && o.title !== t.title).slice(0, 12);
      if (distractors.length < 3) continue;
      const options = shuffle([
        { id: t.id, title: t.title, artistName: t.artistName },
        ...shuffle(distractors).slice(0, 3).map((o) => ({ id: o.id, title: o.title, artistName: o.artistName })),
      ]);
      questions.push({ id: t.id, lyric, options, correctId: t.id });
    }
    return { count: questions.length, questions };
  });
}
