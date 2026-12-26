/**
 * Telegram public channel & group crawler (zero-disk).
 *
 * Public Telegram channels expose web-preview feeds at `https://t.me/s/<username>`.
 * Public groups (such as `https://t.me/Onlymusiccannsaveuss`) only expose group
 * metadata on `t.me/` unless a bot is present in the group, so the parser
 * explicitly detects groups and reports that state honestly rather than failing
 * silently.
 */
import { USER_AGENT, extractMp3s } from '@kanzhe/sourcer';
import { telegramApiBase } from './telegram';

export interface TelegramCrawlSource {
  username: string;
  url: string;
  label: string;
  kind: 'channel' | 'group';
  genre: string;
}

/**
 * Verified Telegram music channels and user-requested groups.
 */
export const TELEGRAM_CRAWL_SOURCES: TelegramCrawlSource[] = [
  {
    username: 'Onlymusiccannsaveuss',
    url: 'https://t.me/Onlymusiccannsaveuss',
    label: 'Playlist🪬💙 (گروه موزیک)',
    kind: 'group',
    genre: 'Playlist / Mixed',
  },
  {
    username: 'RadioJavan',
    url: 'https://t.me/RadioJavan',
    label: 'رادیو جوان (Radio Javan)',
    kind: 'channel',
    genre: 'Persian Pop',
  },
  {
    username: 'RJMix',
    url: 'https://t.me/RJMix',
    label: 'رادیو جوان میکس (RJ Mix)',
    kind: 'channel',
    genre: 'DJ Mix / Podcast',
  },
  {
    username: 'melodify_official',
    url: 'https://t.me/melodify_official',
    label: 'ملودیفای (Melodify)',
    kind: 'channel',
    genre: 'Persian Pop',
  },
  {
    username: 'shahinnajafi',
    url: 'https://t.me/shahinnajafi',
    label: 'شاهین نجفی (Shahin Najafi)',
    kind: 'channel',
    genre: 'Persian Rock / Rap',
  },
  {
    username: 'navahang',
    url: 'https://t.me/navahang',
    label: 'نواهنگ (Navahang)',
    kind: 'channel',
    genre: 'Persian Pop',
  },
  {
    username: 'kouroshyaghmaei',
    url: 'https://t.me/kouroshyaghmaei',
    label: 'کوروش یغمایی (Kourosh Yaghmaei)',
    kind: 'channel',
    genre: 'Persian Rock',
  },
  {
    username: 'rapfa',
    url: 'https://t.me/rapfa',
    label: 'رپ‌فا (RapFa)',
    kind: 'channel',
    genre: 'Persian Rap',
  },
  {
    username: 'RadioFarda',
    url: 'https://t.me/RadioFarda',
    label: 'رادیو فردا (Radio Farda)',
    kind: 'channel',
    genre: 'Podcast / Music',
  },
];

export interface TelegramParsedTrack {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  streamUrl: string;
  resolveUrl?: string;
  source: string;
  bitrate: number;
  postUrl: string;
}

export interface TelegramCrawlResult {
  username: string;
  isGroup: boolean;
  pageTitle?: string;
  membersText?: string;
  notice?: string;
  tracks: TelegramParsedTrack[];
}

export function parseTelegramUsername(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^@[A-Za-z0-9_]{4,32}$/.test(trimmed)) return trimmed.slice(1);
  if (/^[A-Za-z0-9_]{4,32}$/.test(trimmed)) return trimmed;
  const m = trimmed.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,32})(?:[/?#].*)?$/i);
  return m ? m[1]! : null;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function extractTrackFromText(rawText: string): { artist: string; title: string } | null {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^https?:\/\//i.test(l) && !/^@/i.test(l) && !/^#/.test(l));

  if (lines.length === 0) return null;

  // Pattern 1: "New Song: Shadmehr Aghili - "Dorane To Tamoomeh""
  for (const line of lines.slice(0, 4)) {
    const m = line.match(/^(?:New\s+(?:Song|Track|Music)\s*:\s*)?(.+?)\s+[-–—]\s+"?([^"\n]+)"?$/i);
    if (m && m[1] && m[2] && m[1].length < 80 && m[2].length < 100) {
      return {
        artist: m[1].replace(/^New\s+(?:Song|Track|Music)\s*:\s*/i, '').trim(),
        title: m[2].replace(/^"+|"+$/g, '').trim(),
      };
    }
  }

  // Pattern 2: Melodify style: "🎤آهنگ جدید نیواد" followed by '"غریبه"'
  for (let i = 0; i < Math.min(lines.length - 1, 3); i++) {
    const l0 = lines[i]!.replace(/[^\p{L}\p{N}\s‌]/gu, ' ').replace(/\s+/g, ' ').trim();
    const persianLead = l0.match(/^(?:آهنگ|موزیک|تک\s*آهنگ|قطعه)\s+جدید\s+(.+)$/);
    if (persianLead && persianLead[1]) {
      const nextLine = lines[i + 1]!.replace(/^"+|"+$/g, '').trim();
      if (nextLine && nextLine.length < 100) {
        return { artist: persianLead[1].trim(), title: nextLine };
      }
    }
  }

  // Pattern 3: Podcast style "Host: #DJ_Taahaa" + "Podcast: #TimeLapse"
  const hostLine = lines.find((l) => /^Host\s*:/i.test(l));
  const podLine = lines.find((l) => /^Podcast\s*:/i.test(l));
  if (hostLine && podLine) {
    return {
      artist: hostLine.replace(/^Host\s*:\s*/i, '').replace(/#/g, '').replace(/_/g, ' ').trim(),
      title: podLine.replace(/^Podcast\s*:\s*/i, '').replace(/#/g, '').replace(/_/g, ' ').trim(),
    };
  }

  return null;
}

export function parseTelegramChannelHtml(html: string, username: string): TelegramCrawlResult {
  const ogTitleMatch = html.match(/<meta\s+property="og:title"\s+content="([^"]*)"/i);
  const pageTitle = ogTitleMatch ? decodeHtmlEntities(ogTitleMatch[1]!) : username;
  const extraMatch = html.match(/<div\s+class="tgme_page_extra"[^>]*>([^<]+)<\/div>/i);
  const membersText = extraMatch ? decodeHtmlEntities(extraMatch[1]!.trim()) : undefined;

  const blocks = html.split('<div class="tgme_widget_message_wrap');
  if (blocks.length <= 1) {
    const isGroup = Boolean(membersText && /members?/i.test(membersText));
    return {
      username,
      isGroup,
      pageTitle,
      membersText,
      notice: isGroup
        ? `«${pageTitle}» یک گروه تلگرامی (${membersText}) است؛ تلگرام آرشیو پیام‌های گروه را در پیش‌نمایش وب (t.me/s) منتشر نمی‌کند. برای خزش خودکار گروه، باید ربات سایت را به گروه اضافه کنید. کانال‌های عمومی تلگرام در لیست زیر مستقیماً قابل اسکن هستند.`
        : `هیچ پیام عمومی در پیش‌نمایش وب کانال @${username} یافت نشد.`,
      tracks: [],
    };
  }

  const tracks: TelegramParsedTrack[] = [];
  const seen = new Set<string>();

  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i]!;
    const postMatch = block.match(/data-post="([^"]+)"/i);
    const postRef = postMatch ? postMatch[1]! : `${username}/${i}`;
    const postUrl = `https://t.me/${postRef}`;

    const coverMatch = block.match(/tgme_widget_message_photo_wrap[^>]*background-image:url\('([^']+)'\)/i);
    const coverUrl = coverMatch ? coverMatch[1]! : undefined;

    const textMatch = block.match(/<div\s+class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const cleanText = textMatch ? stripTags(textMatch[1]!) : '';

    const docTitleMatch = block.match(/<div\s+class="tgme_widget_message_document_title"[^>]*>([\s\S]*?)<\/div>/i);
    const docTitle = docTitleMatch ? stripTags(docTitleMatch[1]!).replace(/\.mp3$/i, '') : '';

    const audioSrcMatch = block.match(/<audio[^>]+src="([^"]+)"/i);
    const mp3Links = extractMp3s(block);
    const ytMatch = block.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i);

    let artist = '';
    let title = '';

    if (docTitle) {
      const parsed = extractTrackFromText(docTitle);
      if (parsed) {
        artist = parsed.artist;
        title = parsed.title;
      } else {
        artist = pageTitle || username;
        title = docTitle;
      }
    } else if (cleanText) {
      const parsed = extractTrackFromText(cleanText);
      if (parsed) {
        artist = parsed.artist;
        title = parsed.title;
      }
    }

    if (!title && !mp3Links[0] && !ytMatch) continue;
    if (!title) {
      title = `Telegram Track ${postRef.split('/').pop() ?? i}`;
      artist = pageTitle || username;
    }

    const dedupeKey = `${artist.toLowerCase()}::${title.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const streamUrl = mp3Links[0] ?? audioSrcMatch?.[1] ?? '';
    const resolveUrl = ytMatch
      ? `https://www.youtube.com/watch?v=${ytMatch[1]}`
      : !mp3Links[0]
        ? `ytsearch1:${artist} ${title}`
        : undefined;

    tracks.push({
      id: `tg-${Buffer.from(postRef).toString('base64url')}`,
      title,
      artist,
      coverUrl,
      streamUrl,
      resolveUrl,
      source: 'TELEGRAM',
      bitrate: mp3Links[0] ? (/320/i.test(mp3Links[0]) ? 320 : 128) : 192,
      postUrl,
    });
  }

  return {
    username,
    isGroup: false,
    pageTitle,
    membersText,
    tracks: tracks.reverse(),
  };
}

export async function collectTelegramGroupTracks(
  username: string,
  botToken: string,
  limit = 20,
): Promise<TelegramParsedTrack[]> {
  if (!botToken.trim()) return [];
  try {
    const res = await fetch(`${telegramApiBase()}/bot${botToken.trim()}/getUpdates?limit=100`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      ok?: boolean;
      result?: Array<{
        message?: {
          message_id?: number;
          chat?: { username?: string };
          text?: string;
          caption?: string;
          audio?: { performer?: string; title?: string };
        };
      }>;
    };
    if (!data.ok || !Array.isArray(data.result)) return [];
    const target = username.toLowerCase();
    const out: TelegramParsedTrack[] = [];
    const seen = new Set<string>();
    for (const upd of data.result) {
      const msg = upd.message;
      if (!msg?.chat?.username || msg.chat.username.toLowerCase() !== target) continue;
      let artist = msg.audio?.performer?.trim() ?? '';
      let title = msg.audio?.title?.trim() ?? '';
      const body = (msg.text || msg.caption || '').trim();
      if (!title && body) {
        const parsed = extractTrackFromText(body);
        if (parsed) {
          artist = parsed.artist;
          title = parsed.title;
        }
      }
      if (!title) continue;
      if (!artist) artist = username;
      const key = `${artist.toLowerCase()}::${title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ytMatch = body.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
      const mp3s = extractMp3s(body);
      out.push({
        id: `tgg-${msg.message_id ?? out.length}`,
        title,
        artist,
        streamUrl: mp3s[0] ?? '',
        resolveUrl: ytMatch ? `https://www.youtube.com/watch?v=${ytMatch[1]}` : !mp3s[0] ? `ytsearch1:${artist} ${title}` : undefined,
        source: 'TELEGRAM',
        bitrate: mp3s[0] ? 320 : 192,
        postUrl: `https://t.me/${username}/${msg.message_id ?? ''}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

export async function crawlTelegramSource(target: string, limit = 20): Promise<TelegramCrawlResult> {
  const username = parseTelegramUsername(target);
  if (!username) {
    return {
      username: target,
      isGroup: false,
      notice: 'لینک یا شناسه تلگرام نامعتبر است.',
      tracks: [],
    };
  }

  const res = await fetch(`https://t.me/s/${encodeURIComponent(username)}`, {
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    return {
      username,
      isGroup: false,
      notice: `دریافت پیش‌نمایش تلگرام برای @${username} ناموفق بود (HTTP ${res.status}).`,
      tracks: [],
    };
  }

  const html = await res.text();
  const parsed = parseTelegramChannelHtml(html, username);
  if (parsed.isGroup && parsed.tracks.length === 0 && process.env.TELEGRAM_BOT_TOKEN) {
    const botTracks = await collectTelegramGroupTracks(username, process.env.TELEGRAM_BOT_TOKEN, limit);
    if (botTracks.length > 0) {
      return {
        ...parsed,
        notice: `از طریق ربات تلگرام، ${botTracks.length} قطعه از گروه «${parsed.pageTitle ?? username}» دریافت شد.`,
        tracks: botTracks,
      };
    }
  }
  return {
    ...parsed,
    tracks: parsed.tracks.slice(0, limit),
  };
}

export async function searchTelegramPresets(query: string, limit = 15): Promise<TelegramParsedTrack[]> {
  const channels = TELEGRAM_CRAWL_SOURCES.filter((s) => s.kind === 'channel').slice(0, 5);
  const results = await Promise.allSettled(channels.map((ch) => crawlTelegramSource(ch.username, 12)));
  const q = query.trim().toLowerCase();
  const isGeneric = !q || q === 'telegram' || q === 'تلگرام';

  const all: TelegramParsedTrack[] = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const t of r.value.tracks) {
      if (isGeneric || t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)) {
        all.push(t);
      }
    }
  }
  return all.slice(0, limit);
}
