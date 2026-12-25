/**
 * AI Audio Intelligence Engine — prompt-to-playlist generator & dynamic Persian AI DJ commentary.
 */
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { publicTracks } from './lib';
import { userFromRequest } from './auth';

export type DetectedMood = 'energetic' | 'calm' | 'melancholic' | 'happy' | 'nostalgic' | 'party' | 'focus' | 'workout' | 'general';

export interface PromptAnalysis {
  mood: DetectedMood;
  genre: string | null;
  isClassicEra: boolean;
  cleanKeywords: string[];
  suggestedTitle: string;
  suggestedDescription: string;
}

const STOP_WORDS = new Set([
  'برای', 'یک', 'یه', 'پلی‌لیست', 'پلی', 'لیست', 'اهنگ', 'آهنگ', 'آهنگ‌های', 'موزیک', 'ترک',
  'می‌خوام', 'میخوام', 'پخش', 'کن', 'بزار', 'بساز', 'با', 'از', 'در', 'به', 'رو', 'که', 'و',
  'playlist', 'music', 'songs', 'track', 'give', 'make', 'create', 'for', 'the', 'a',
]);

export function parsePromptIntent(rawPrompt: string): PromptAnalysis {
  const p = rawPrompt.toLowerCase().trim();

  let mood: DetectedMood = 'general';
  let isClassicEra = false;
  let genre: string | null = null;

  // Mood detection
  if (/(ورزش|باشگاه|انرژیک|تمرین|دویدن|workout|gym|fitness|running)/.test(p)) {
    mood = 'workout';
  } else if (/(پارتی|مهمونی|رقص|دی‌جی|باشگاه|party|club|dance)/.test(p)) {
    mood = 'party';
  } else if (/(شاد|انرژی|سرخوش|شادی|upbeat|happy|joy)/.test(p)) {
    mood = 'happy';
  } else if (/(غمگین|دلتنگی|تنهایی|گریه|شکست|عاشقانه غمگین|sad|heartbreak|melancholy|crying)/.test(p)) {
    mood = 'melancholic';
  } else if (/(آرامش|خواب|ریلکس|ریلکسیشن|مطالعه|تمرکز|کتاب|شبانه|chill|relax|calm|sleep|study|focus)/.test(p)) {
    mood = 'calm';
  } else if (/(قدیمی|خاطره|نوستالژی|نوستالژیک|دهه ۶۰|دهه ۷۰|دهه ۵۰|زیرخاکی|oldies|nostalgia|retro|vintage)/.test(p)) {
    mood = 'nostalgic';
    isClassicEra = true;
  }

  // Genre detection
  if (/(سنتی|اصیل|دستگاهی|آواز|سنتی ایرانی|traditional)/.test(p)) {
    genre = 'سنتی';
  } else if (/(رپ|هیپ[\s‌-]?هاپ|ترپ|rap|hip[\s-]?hop)/.test(p)) {
    genre = 'رپ';
  } else if (/(راک|متال|گیتار الکتریک|rock|metal)/.test(p)) {
    genre = 'راک';
  } else if (/(پاپ|pop)/.test(p)) {
    genre = 'پاپ';
  } else if (/(الکترونیک|هاوس|تکنو|ambient|electronic|house|techno)/.test(p)) {
    genre = 'الکترونیک';
  } else if (/(جاز|بلوز|jazz|blues)/.test(p)) {
    genre = 'جاز';
  }

  // Extract keywords
  const tokens = p
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));

  const cleanKeywords = Array.from(new Set(tokens)).slice(0, 5);

  const moodTitles: Record<DetectedMood, string> = {
    workout: 'پلی‌لیست پرانرژی باشگاه و تمرین',
    party: 'پلی‌لیست ریتمیک دورهمی و رقص',
    happy: 'حال خوش و موزیک‌های انرژی‌بخش',
    melancholic: 'لحظات بارانی و خاطرات پاییزی',
    calm: 'آرامش ذهن و تمرکز شبانه',
    nostalgic: 'سفر در زمان: گلچین نوستالژی',
    focus: 'موسیقی بی‌کلام و تمرکز بالا',
    energetic: 'بمب انرژی و حال مثبت',
    general: rawPrompt.length < 30 ? `پلی‌لیست اختصاصی: ${rawPrompt}` : 'میکس هوشمند هوش مصنوعی',
  };

  const title = moodTitles[mood];
  const description = `پلی‌لیست اختصاصی ساخته‌شده توسط هوش مصنوعی بر اساس درخواست: «${rawPrompt}»`;

  return {
    mood,
    genre,
    isClassicEra,
    cleanKeywords,
    suggestedTitle: title,
    suggestedDescription: description,
  };
}

export interface DjSpeechContext {
  currentTrackTitle?: string;
  currentArtist?: string;
  nextTrackTitle?: string;
  nextArtist?: string;
  timeOfDay?: 'morning' | 'afternoon' | 'evening' | 'night';
  mood?: string;
}

export function generatePersianDjSpeech(ctx: DjSpeechContext): {
  script: string;
  energyLevel: 'high' | 'medium' | 'mellow';
  estimatedDurationSec: number;
} {
  const current = ctx.currentArtist && ctx.currentTrackTitle ? `قطعه «${ctx.currentTrackTitle}» از ${ctx.currentArtist}` : null;
  const next = ctx.nextArtist && ctx.nextTrackTitle ? `«${ctx.nextTrackTitle}» با صدای ${ctx.nextArtist}` : null;

  let script = '';
  let energyLevel: 'high' | 'medium' | 'mellow' = 'medium';

  const timeGreeting: Record<string, string> = {
    morning: 'صبح قشنگتون بخیر! امیدوارم یک روز عالی و پر از اتفاق‌های خوب پیش روتون باشه.',
    afternoon: 'عصرتون به‌خیر و شادی، همراه ما هستید در رادیو هوشمند رادیو کانژه.',
    evening: 'غروب دلنشینتون بخیر، وقتشه کمی خستگی روز رو با نوای موسیقی در کنیم.',
    night: 'شب آرومتون بخیر شنونده همراه رادیو کانژه.',
  };

  const greeting = ctx.timeOfDay ? timeGreeting[ctx.timeOfDay] : 'سلام به همه همراهان گرامی رادیو کانژه!';

  if (current && next) {
    if (ctx.mood === 'party' || ctx.mood === 'happy') {
      script = `${greeting} بعد از شنیدن ریتم جذاب ${current}، انرژی رو بالا نگه می‌داریم و میریم سراغ ${next}. ولوم رو بیشتر کنید!`;
      energyLevel = 'high';
    } else if (ctx.mood === 'calm' || ctx.mood === 'melancholic') {
      script = `${greeting} از شنیدن ${current} لذت بردیم. حالا همراه میشیم با نوای دلنشین و آرام‌بخش ${next}. در آرامش بشنوید.`;
      energyLevel = 'mellow';
    } else {
      script = `${greeting} امیدوارم از شنیدن ${current} لذت برده باشید. حالا بدون معطلی میریم سراغ اثر شنیدنی ${next}. همراه ما باشید.`;
      energyLevel = 'medium';
    }
  } else if (next) {
    script = `${greeting} برای لحظات پیش رو، براتون آهنگ شنیدنی ${next} رو انتخاب کردیم. امیدوارم حسابی باهاش خاطره‌سازی کنید.`;
    energyLevel = 'medium';
  } else {
    script = `${greeting} با گلچینی از بهترین آثار موسیقی در خدمتتون هستیم. موسیقی خوب، حس خوب زندگیه.`;
    energyLevel = 'medium';
  }

  const wordCount = script.split(/\s+/).length;
  const estimatedDurationSec = Math.max(4, Math.round(wordCount / 2.5));

  return {
    script,
    energyLevel,
    estimatedDurationSec,
  };
}

export async function registerAiRoutes(app: FastifyInstance) {
  /** Generate a themed playlist from natural language prompt in Persian or English. */
  app.post('/api/v1/ai/prompt-playlist', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string', minLength: 2, maxLength: 300 },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
          /** Mood slug from the app (workout, party, calm, cafe…). */
          mood: { type: 'string', maxLength: 40 },
          /** Explicit genre hints; authoritative over prompt keyword guesses. */
          genres: { type: 'array', items: { type: 'string' }, maxItems: 12 },
        },
      },
    },
  }, async (req, reply) => {
    // Every call runs a full catalogue query (and the LLM); anonymous callers
    // could drive that for free.
    const caller = await userFromRequest(req);
    if (!caller) return reply.code(401).send({ error: 'برای ساخت پلی‌لیست هوشمند باید وارد حساب خود شوید.' });
    const { prompt, limit, mood, genres } = (req.body ?? {}) as {
      prompt: string;
      limit?: number;
      mood?: string;
      genres?: string[];
    };
    const take = Math.min(Math.max(Number(limit) || 20, 1), 50);

    const analysis = parsePromptIntent(prompt);

    // Build query conditions
    const whereConditions: Prisma.TrackWhereInput[] = [];

    // A mood must select a *style*, not a word. Without this the prompt's English
    // keywords ("workout gym energy") filtered titles they could never match and
    // the endpoint quietly fell back to the newest tracks — which is why every
    // mood played the same unrelated list.
    const MOOD_GENRES: Record<string, string[]> = {
      workout: ['Hip-Hop/Rap', 'Trap', 'Electronic', 'House', 'Dubstep', 'Drum & Bass', 'Rock'],
      party: ['Pop', 'House', 'Electronic', 'Trap', 'Dubstep', 'Dance'],
      calm: ['Lo-Fi', 'Jazz', 'Folk', 'Ambient', 'Classical', 'Acoustic'],
      cafe: ['Jazz', 'Lo-Fi', 'Folk', 'Acoustic'],
      drive: ['Rock', 'Pop', 'Electronic', 'Country'],
      rain: ['Lo-Fi', 'Folk', 'Jazz', 'Ambient'],
      sleep: ['Ambient', 'Classical', 'Lo-Fi'],
      focus: ['Lo-Fi', 'Ambient', 'Classical', 'Electronic'],
      happy: ['Pop', 'Dance', 'House'],
      melancholic: ['Folk', 'Lo-Fi', 'Rock'],
      nostalgic: ['Folk', 'Pop', 'Jazz'],
      general: [],
    };
    const moodKey = (mood ?? analysis.mood ?? 'general').toLowerCase();
    const hintGenres = (genres ?? []).filter((g) => typeof g === 'string' && g.trim());
    const wantedGenres = hintGenres.length ? hintGenres : MOOD_GENRES[moodKey] ?? [];
    if (wantedGenres.length > 0) {
      whereConditions.push({
        OR: wantedGenres.map((g) => ({ genre: { contains: g, mode: 'insensitive' } })),
      });
    }

    if (analysis.genre) {
      whereConditions.push({
        genre: { contains: analysis.genre, mode: 'insensitive' },
      });
    }

    if (analysis.isClassicEra) {
      whereConditions.push({
        OR: [
          { releaseYear: { lte: 2005 } },
          { releaseYear: { gte: 1350, lte: 1385 } },
        ],
      });
    }

    if (analysis.cleanKeywords.length > 0 && wantedGenres.length === 0) {
      whereConditions.push({
        OR: analysis.cleanKeywords.flatMap((kw) => [
          { title: { contains: kw, mode: 'insensitive' } },
          { artistName: { contains: kw, mode: 'insensitive' } },
          { searchText: { contains: kw } },
        ]),
      });
    }

    const baseWhere = { hiddenFromPublic: false, hasMeasuredStream: true };
    const searchWhere = whereConditions.length > 0
      ? { AND: [baseWhere, ...whereConditions] }
      : baseWhere;
    let tracks = await prisma.track.findMany({
      where: searchWhere,
      orderBy: { createdAt: 'desc' },
      take,
    });

    // If query was too specific or archive has few matches, fall back to best available catalog
    if (tracks.length < 5 && wantedGenres.length === 0) {
      const fallbackTracks = await prisma.track.findMany({
        where: {
          hiddenFromPublic: false,
          hasMeasuredStream: true,
          id: { notIn: tracks.map((t) => t.id) },
        },
        orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
        take: take - tracks.length,
      });
      tracks = [...tracks, ...fallbackTracks];
    }

    return reply.send({
      prompt,
      analysis: {
        mood: analysis.mood,
        genre: analysis.genre,
        isClassicEra: analysis.isClassicEra,
      },
      title: analysis.suggestedTitle,
      description: analysis.suggestedDescription,
      tracks: publicTracks(tracks),
      count: tracks.length,
    });
  });

  /** AI DJ Spoken Commentary & Audio Intro Generator. */
  app.get('/api/v1/ai/dj-intro', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (req) => {
    const q = (req.query ?? {}) as {
      currentTrackTitle?: string;
      currentArtist?: string;
      nextTrackTitle?: string;
      nextArtist?: string;
      timeOfDay?: 'morning' | 'afternoon' | 'evening' | 'night';
      mood?: string;
    };

    return generatePersianDjSpeech(q);
  });
}
