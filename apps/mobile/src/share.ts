/**
 * Sharing helpers for the mobile app.
 *
 * Links sent to friends must open in a browser: the old `kanzhe://track/<id>`
 * scheme only resolved for someone who already had the app installed, and most
 * messengers never linkified a custom scheme at all. The web page
 * `https://kanzhe.ir/track/<slug|id>` accepts both a slug and a UUID and hands
 * the track over to the app when it is installed.
 */
import { Linking, NativeModules, Platform, Share } from 'react-native';
import { normalizePersian } from './persian';

export const WEB_ORIGIN = 'https://kanzhe.ir';

export interface ShareableTrack {
  id: string;
  slug?: string | null;
  title: string;
  artistName: string;
}

/** Public web page for a track (slug preferred: readable and stable). */
export function trackWebUrl(track: { id: string; slug?: string | null }): string {
  const raw = (track.slug ?? '').trim() || track.id;
  return `${WEB_ORIGIN}/track/${encodeURIComponent(raw)}`;
}

export function trackShareMessage(
  track: ShareableTrack,
  opts: { lyric?: string | null; fa?: boolean } = {},
): string {
  const fa = opts.fa ?? true;
  const title = normalizePersian(track.title);
  const artist = normalizePersian(track.artistName);
  const url = trackWebUrl(track);
  const quote = opts.lyric ? `\n«${normalizePersian(opts.lyric)}»\n` : '';
  if (fa) return `${title} — ${artist}${quote}\nدر رادیو کانژه بشنو:\n${url}`;
  return `${title} — ${artist}${quote}\nListen on Kanzhe Radio:\n${url}`;
}

export function trackShareTitle(track: ShareableTrack): string {
  return `${normalizePersian(track.title)} — ${normalizePersian(track.artistName)}`;
}

/** Open the OS share sheet with the track text and its public web link. */
export async function shareTrack(
  track: ShareableTrack,
  opts: { lyric?: string | null; fa?: boolean } = {},
): Promise<void> {
  const message = trackShareMessage(track, opts);
  const title = trackShareTitle(track);
  const payload = Platform.OS === 'ios'
    ? { message, url: trackWebUrl(track), title }
    : { message, title };
  await Share.share(payload).catch(() => undefined);
}

type ClipboardBridge = { copyToClipboard?: (text: string) => Promise<boolean> };

/** Copy plain text to the system clipboard through the native bridge. */
export async function copyText(text: string): Promise<boolean> {
  const bridge = (NativeModules as { KanzheMedia?: ClipboardBridge }).KanzheMedia;
  if (!bridge?.copyToClipboard) return false;
  try {
    return Boolean(await bridge.copyToClipboard(text));
  } catch {
    return false;
  }
}

export function whatsappShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function telegramShareUrl(url: string, text: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}

export async function openShareTarget(url: string): Promise<boolean> {
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}
