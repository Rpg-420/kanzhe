/**
 * Canonical Artist Matching (Persian + Finglish deduplication).
 * Prevents duplicate Artist rows when crawlers encounter the same artist
 * written in Persian ("شادمهر عقیلی"), Finglish ("Shadmehr Aghili"), or with
 * prefixes like "DJ " / "دیجی ".
 */
import { prisma } from '../db';
import { slugify } from '../lib';
import { normalizeFa } from './search-core';

const FA_TO_LATIN: Record<string, string> = {
  ا: 'a', آ: 'a', أ: 'a', إ: 'a', ء: '',
  ب: 'b', پ: 'p', ت: 't', ط: 't', ث: 's', س: 's', ص: 's',
  ج: 'j', چ: 'ch', ح: 'h', ه: 'h', خ: 'kh',
  د: 'd', ذ: 'z', ز: 'z', ض: 'z', ظ: 'z',
  ر: 'r', ژ: 'zh', ش: 'sh', ع: 'a', غ: 'gh', ق: 'gh',
  ف: 'f', ک: 'k', ك: 'k', گ: 'g', ل: 'l', م: 'm', ن: 'n',
  و: 'v', ی: 'i', ي: 'i', ئ: 'i', ة: 'h',
};

function transliteratePersian(input: string): string {
  let out = '';
  for (const ch of input) {
    out += FA_TO_LATIN[ch] ?? ch;
  }
  return out;
}

/**
 * Produces a phonetic Latin skeleton for comparing Persian & Finglish names.
 */
export function canonicalArtistKey(raw: string): string {
  const cleaned = normalizeFa(raw)
    .toLowerCase()
    .replace(/\b(dj|feat|ft|featuring|vs|and)\b/g, ' ')
    .replace(/(دیجی|دی‌جی|فیت|همراه با)/g, ' ');

  const latin = transliteratePersian(cleaned)
    .replace(/ph/g, 'f')
    .replace(/q/g, 'gh')
    .replace(/ee|y/g, 'i')
    .replace(/oo|ou|uu|w/g, 'v')
    .replace(/[aeo]/g, '')
    .replace(/[^a-z0-9]/g, '');

  // Collapse consecutive duplicate consonants/vowels (e.g. "mohammad" -> "mohamad")
  return latin.replace(/(.)\1+/g, '$1');
}

/**
 * Resolves an existing Artist by exact, case-insensitive, or Persian/Finglish
 * phonetic match, creating one only if no canonical match exists.
 */
export async function resolveOrCreateArtist(rawName: string) {
  const name = normalizeFa(rawName).trim() || 'Unknown Artist';

  const exact = await prisma.artist.findFirst({
    where: { name: { equals: name, mode: 'insensitive' } },
  });
  if (exact) return exact;

  const targetKey = canonicalArtistKey(name);
  if (targetKey.length >= 3) {
    const candidates = await prisma.artist.findMany({
      select: { id: true, name: true, slug: true, avatarUrl: true, bio: true, bannerUrl: true, verified: true },
      take: 1000,
    });
    const matched = candidates.find((a) => canonicalArtistKey(a.name) === targetKey);
    if (matched) return matched;
  }

  try {
    return await prisma.artist.create({
      data: { name, slug: slugify(name, 'artist') },
    });
  } catch {
    // A concurrent writer may have created this artist between the lookup and the
    // insert — the unique indexes on (name) and (slug) reject ours. Re-read by the
    // same rules instead of returning null: during the 3k-track Audius import this
    // path silently dropped a track because the re-read used an exact, case-
    // sensitive match and the winner had a different spelling.
    const byName = await prisma.artist.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (byName) return byName;

    const baseSlug = slugify(name, 'artist');
    const bySlug = await prisma.artist.findUnique({ where: { slug: baseSlug } });
    if (bySlug && bySlug.name.toLowerCase() === name.toLowerCase()) return bySlug;

    // Same slug, different name: keep the existing row, make ours unique.
    return prisma.artist
      .create({ data: { name, slug: `${baseSlug}-${Math.random().toString(36).slice(2, 6)}` } })
      .catch(() => null);
  }
}
