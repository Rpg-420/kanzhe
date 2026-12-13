/**
 * Genre taxonomy for the crawler, in three search languages.
 *
 * The admin's complaint was concrete: searching «پاپ فارسی» on a source only
 * returns rows whose titles are written in Persian, so English- and
 * Finglish-titled releases (the bulk of streaming catalogues) never appeared.
 * Each genre therefore carries its search phrases in three scripts, and the
 * crawler panel picks one language at a time — same genre, three doors.
 */
export type GenreLang = 'fa' | 'en' | 'finglish';

export interface GenreDef {
  id: string;
  /** Persian label, also stored as the track's `genre` value. */
  fa: string;
  en: string;
  queries: Record<GenreLang, string[]>;
}

export const GENRE_LANGS: Array<{ id: GenreLang; label: string; hint: string }> = [
  { id: 'fa', label: 'فارسی', hint: 'عبارت‌های فارسی — تیترهای فارسی را پیدا می‌کند' },
  { id: 'en', label: 'English', hint: 'English phrases — releases titled in English' },
  { id: 'finglish', label: 'فینگلیش', hint: 'Finglish phrases — «pop farsi»، «ahang shad» …' },
];

export const GENRES: GenreDef[] = [
  {
    id: 'pop-fa', fa: 'پاپ فارسی', en: 'Persian Pop',
    queries: {
      fa: ['پاپ فارسی', 'آهنگ پاپ ایرانی', 'ترانه پاپ ایرانی'],
      en: ['Persian pop', 'Iranian pop music', 'Farsi pop songs'],
      finglish: ['pop farsi', 'ahang pop irani', 'irani pop music'],
    },
  },
  {
    id: 'pop', fa: 'پاپ', en: 'Pop',
    queries: {
      fa: ['آهنگ پاپ خارجی', 'پاپ روز دنیا'],
      en: ['pop hits', 'top pop songs', 'pop playlist'],
      finglish: ['pop khareji', 'ahang pop jadid'],
    },
  },
  {
    id: 'rap-fa', fa: 'رپ فارسی', en: 'Persian Rap',
    queries: {
      fa: ['رپ فارسی', 'هیپ هاپ فارسی', 'ترک رپ ایرانی'],
      en: ['Persian rap', 'Iranian hip hop', 'Farsi rap'],
      finglish: ['rap farsi', 'hiphop farsi', 'track rap irani'],
    },
  },
  {
    id: 'hiphop', fa: 'هیپ‌هاپ و رپ', en: 'Hip-Hop',
    queries: {
      fa: ['هیپ هاپ خارجی', 'رپ آمریکایی'],
      en: ['hip hop hits', 'rap songs', 'new rap'],
      finglish: ['hiphop khareji', 'rap amrikayi'],
    },
  },
  {
    id: 'traditional-fa', fa: 'سنتی ایرانی', en: 'Persian Traditional',
    queries: {
      fa: ['موسیقی سنتی ایرانی', 'ردیف ایرانی', 'آواز سنتی'],
      en: ['Persian traditional music', 'Iranian classical radif'],
      finglish: ['musighi sonnati', 'avaz sonnati', 'radif irani'],
    },
  },
  {
    id: 'folk', fa: 'فولک و محلی', en: 'Folk',
    queries: {
      fa: ['موسیقی محلی ایرانی', 'آهنگ کردی', 'آهنگ لری', 'آهنگ ترکی'],
      en: ['Persian folk songs', 'Kurdish music', 'Azari music'],
      finglish: ['ahang kordi', 'ahang lori', 'musighi mahali'],
    },
  },
  {
    id: 'rock', fa: 'راک', en: 'Rock',
    queries: { fa: ['راک خارجی'], en: ['rock hits', 'classic rock', 'alternative rock'], finglish: ['rock khareji', 'ahang rock'] },
  },
  {
    id: 'rock-fa', fa: 'راک ایرانی', en: 'Persian Rock',
    queries: { fa: ['راک ایرانی', 'آهنگ راک فارسی'], en: ['Persian rock', 'Iranian rock band'], finglish: ['rock irani', 'band rock farsi'] },
  },
  {
    id: 'electronic', fa: 'الکترونیک', en: 'Electronic',
    queries: { fa: ['موسیقی الکترونیک'], en: ['electronic music', 'EDM mix', 'synthwave'], finglish: ['musighi electronic', 'edm farsi'] },
  },
  {
    id: 'house', fa: 'هاوس و تکنو', en: 'House / Techno',
    queries: { fa: ['موسیقی هاوس', 'تکنو'], en: ['house music mix', 'deep house', 'techno live set'], finglish: ['house music farsi', 'techno mix'] },
  },
  {
    id: 'lofi', fa: 'لوفای', en: 'Lo-Fi',
    queries: { fa: ['لوفای', 'موسیقی آرام مطالعه'], en: ['lofi hip hop', 'chill lofi mix', 'lofi study beats'], finglish: ['lofi farsi', 'musighi aram'] },
  },
  {
    id: 'ambient', fa: 'امبینت و مدیتیشن', en: 'Ambient',
    queries: { fa: ['موسیقی مدیتیشن', 'موسیقی آرامش'], en: ['ambient music', 'meditation music', 'sleep music'], finglish: ['musighi meditation', 'aramesh'] },
  },
  { id: 'jazz', fa: 'جاز', en: 'Jazz', queries: { fa: ['جاز'], en: ['jazz standards', 'smooth jazz'], finglish: ['jazz farsi'] } },
  { id: 'blues', fa: 'بلوز', en: 'Blues', queries: { fa: ['بلوز'], en: ['blues music', 'delta blues'], finglish: ['blues farsi'] } },
  { id: 'classical', fa: 'کلاسیک', en: 'Classical', queries: { fa: ['موسیقی کلاسیک'], en: ['classical music', 'piano sonata'], finglish: ['classic music'] } },
  { id: 'rnb', fa: 'آر‌اند‌بی و سول', en: 'R&B / Soul', queries: { fa: ['آر اند بی', 'سول'], en: ['r&b hits', 'soul music', 'neo soul'], finglish: ['rnb farsi'] } },
  { id: 'latin', fa: 'لاتین', en: 'Latin', queries: { fa: ['موسیقی لاتین'], en: ['latin hits', 'reggaeton', 'salsa'], finglish: ['latin music'] } },
  { id: 'kpop', fa: 'کی‌پاپ', en: 'K-Pop', queries: { fa: ['کی پاپ'], en: ['kpop hits', 'k-pop playlist'], finglish: ['kpop'] } },
  { id: 'metal', fa: 'متال', en: 'Metal', queries: { fa: ['متال'], en: ['metal songs', 'heavy metal'], finglish: ['metal farsi'] } },
  { id: 'punk', fa: 'پانک', en: 'Punk', queries: { fa: ['پانک'], en: ['punk rock', 'pop punk'], finglish: ['punk farsi'] } },
  { id: 'country', fa: 'کانتری', en: 'Country', queries: { fa: ['کانتری'], en: ['country music', 'country hits'], finglish: ['country music'] } },
  { id: 'reggae', fa: 'رگه', en: 'Reggae', queries: { fa: ['رگه'], en: ['reggae music', 'dub reggae'], finglish: ['reggae'] } },
  { id: 'indie', fa: 'ایندی', en: 'Indie', queries: { fa: ['ایندی'], en: ['indie music', 'indie folk', 'indie rock'], finglish: ['indie farsi'] } },
  {
    id: 'soundtrack', fa: 'ساندترک و موسیقی فیلم', en: 'Soundtrack',
    queries: {
      fa: ['موسیقی فیلم', 'ساندترک'],
      en: ['movie soundtrack', 'film score', 'ost music'],
      finglish: ['soundtrack film', 'musighi film'],
    },
  },
  { id: 'kids', fa: 'کودکانه', en: 'Kids', queries: { fa: ['آهنگ کودکانه', 'ترانه کودکانه'], en: ['kids songs', 'nursery rhymes'], finglish: ['ahang koodakane'] } },
  {
    id: 'party-fa', fa: 'مهمانی و عروسی', en: 'Persian Party',
    queries: {
      fa: ['آهنگ عروسی ایرانی', 'آهنگ شاد مجلس'],
      en: ['Persian party mix', 'Iranian wedding songs'],
      finglish: ['ahang aroosi', 'ahang shad majles'],
    },
  },
  { id: 'religious', fa: 'مذهبی و نوحه', en: 'Religious', queries: { fa: ['نوحه فارسی', 'مداحی', 'مولودی'], en: ['Persian noha', 'maddahi'], finglish: ['noha farsi', 'maddahi'] } },
  {
    id: 'retro-fa', fa: 'دهه ۶۰ و ۷۰ فارسی', en: 'Persian Retro',
    queries: {
      fa: ['آهنگ قدیمی ایرانی', 'ترانه های خاطره انگیز'],
      en: ['Persian oldies', 'Iranian 70s songs'],
      finglish: ['ahang ghadimi', 'irani oldies'],
    },
  },
  { id: 'retro', fa: 'دهه ۸۰ و ۹۰', en: '80s / 90s', queries: { fa: ['آهنگ دهه هشتاد'], en: ['80s hits', '90s hits', 'throwback playlist'], finglish: ['ahang 80s'] } },
  { id: 'remix', fa: 'رمیکس و مشاپ', en: 'Remix', queries: { fa: ['رمیکس', 'مشاپ'], en: ['remix songs', 'mashup mix'], finglish: ['remix farsi', 'mashup'] } },
];

/** Short Finglish label per genre id — the chip text on the Finglish tab. */
export const FINGLISH_LABELS: Record<string, string> = {
  'pop-fa': 'pop farsi',
  pop: 'pop',
  'rap-fa': 'rap farsi',
  hiphop: 'hiphop',
  'traditional-fa': 'sunnati',
  folk: 'mahali',
  rock: 'rock',
  'rock-fa': 'rock farsi',
  electronic: 'electronic',
  house: 'house techno',
  lofi: 'lofi',
  ambient: 'ambient',
  jazz: 'jazz',
  blues: 'blues',
  classical: 'classic',
  rnb: 'rnb',
  latin: 'latin',
  kpop: 'kpop',
  metal: 'metal',
  punk: 'punk',
  country: 'country',
  reggae: 'reggae',
  indie: 'indie',
  soundtrack: 'soundtrack',
  kids: 'koodakane',
  'party-fa': 'aroosi',
  religious: 'noha',
  'retro-fa': 'ghadimi',
  retro: '80s 90s',
  remix: 'remix',
};

/**
 * The chip label for a genre in a given language. The Persian tab lists Persian
 * names, English lists English names, Finglish lists transliterations — the
 * admin reported that every tab still showed Persian tags, which reads as "the
 * languages are not real".
 */
export function genreLabel(def: GenreDef, lang: GenreLang): string {
  if (lang === 'en') return def.en;
  if (lang === 'finglish') return FINGLISH_LABELS[def.id] ?? def.en;
  return def.fa;
}

/** Match what the admin typed against the taxonomy (by id, fa, en or finglish label). */
export function findGenre(input: string): GenreDef | null {
  const q = input.trim().toLowerCase();
  if (!q) return null;
  return (
    GENRES.find((g) => g.id === q || g.fa === input.trim() || g.en.toLowerCase() === q || FINGLISH_LABELS[g.id]?.toLowerCase() === q) ??
    GENRES.find((g) => g.fa.includes(input.trim()) || g.en.toLowerCase().includes(q)) ??
    null
  );
}

/** Phrases used by one crawl page, in the requested search language. */
export function genreQueries(input: string, page: number, lang: GenreLang = 'fa', width = 1): string[] {
  const def = findGenre(input);
  const all = def ? def.queries[lang] ?? def.queries.fa : [input.trim()];
  const start = Math.max(0, (Math.max(1, page) - 1) * width);
  const out: string[] = [];
  for (let i = 0; i < Math.min(width, all.length); i += 1) out.push(all[(start + i) % all.length]);
  return out.length > 0 ? out : [input.trim()];
}

/** Distinct pages a genre offers in this language before its phrases repeat. */
export function genrePages(input: string, lang: GenreLang = 'fa'): number {
  const def = findGenre(input);
  if (!def) return 1;
  return Math.max(1, (def.queries[lang] ?? def.queries.fa).length);
}
