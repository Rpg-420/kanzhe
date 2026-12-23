/**
 * Direct MP3 Download manager (separate from in-app offline cache pins).
 * Saves clean .mp3 files into FileSystem.documentDirectory + 'downloads/'
 * so listeners can play or export/share them directly on the device.
 */
import * as FileSystem from 'expo-file-system';
import { Platform, Share } from 'react-native';
import type { Track } from '@jamiomusic/core';
import { inferAudioExt } from './api';
import { apiUrl } from './config';
import { captureAsyncGeneration, invalidateAsyncGeneration, isAsyncGenerationCurrent } from './async-generation';

const DOWNLOAD_DIR = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ''}downloads/`;

export interface DirectDownloadEntry {
  filename: string;
  uri: string;
  sizeBytes: number;
}

export async function downloadTrackDirect(
  track: Track,
  headers: Record<string, string>,
): Promise<string> {
  if (track.id.startsWith('dl-') || track.streamUrl.startsWith('file://')) {
    throw new Error('این فایل همین حالا روی دستگاه ذخیره است');
  }
  const myGeneration = captureAsyncGeneration();
  await FileSystem.makeDirectoryAsync(DOWNLOAD_DIR, { intermediates: true });
  const safeName = `${track.artistName}-${track.title}`
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 80);
  // Always ask the origin API for the file. The CDN edge serves the same bytes
  // without `Content-Disposition`, and a resolver row (`/api/v1/discover/...`)
  // has no file until it is resolved per request — the `/stream/:id?download=1`
  // route is the one that always resolves to a real, complete file.
  const url = apiUrl(`/api/v1/stream/${encodeURIComponent(track.id)}?download=1`);
  const ext = inferAudioExt(track.streamUrl);
  // The id is server-supplied: keep only safe characters so a crafted id can
  // never walk out of DOWNLOAD_DIR (`..`, separators).
  const idPart = track.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 6) || 'track';
  const dest = `${DOWNLOAD_DIR}${safeName}-${idPart}${ext}`;
  console.info('[download] start', url, dest);
  const result = await FileSystem.downloadAsync(url, dest, { headers });
  if (!isAsyncGenerationCurrent(myGeneration)) { await FileSystem.deleteAsync(dest, { idempotent: true }); throw new Error('Download cancelled by account change'); }
  console.info('[download] status', result.status, String(result.headers?.['content-type'] ?? ''));
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
    throw new Error(`HTTP ${result.status}`);
  }
  // The API's real container may differ from the URL's extension (an mp4 stream
  // served for a .mp3 source); rename so the saved file plays everywhere.
  const ctype = String(result.headers?.['content-type'] ?? result.headers?.['Content-Type'] ?? '');
  // Both the URL and the container can lie about the extension. Normalise the
  // known audio suffixes (m4a/aac are MP4 containers served as .mp3 by the
  // relay) and strip a stale `.m4a` before appending the real one.
  const isM4a = ctype.includes('mp4') || ctype.includes('m4a');
  const isMp3 = ctype.includes('mpeg');
  const realExt = isM4a ? '.m4a' : isMp3 ? '.mp3' : ext;
  if (realExt !== ext) {
    const fixed = dest.replace(/\.[a-z0-9]+$/i, realExt);
    try {
      await FileSystem.moveAsync({ from: dest, to: fixed });
      return fixed;
    } catch {
      // A failed rename must not point the caller at a path that does not
      // exist: the bytes are still at `dest`.
      return dest;
    }
  }
  return dest;
}

export async function listDirectDownloads(): Promise<DirectDownloadEntry[]> {
  console.info('[download] listing', DOWNLOAD_DIR);
  try {
    await FileSystem.makeDirectoryAsync(DOWNLOAD_DIR, { intermediates: true });
    const names = await FileSystem.readDirectoryAsync(DOWNLOAD_DIR);
    const out: DirectDownloadEntry[] = [];
    for (const filename of names) {
      const uri = `${DOWNLOAD_DIR}${filename}`;
      const info = await FileSystem.getInfoAsync(uri);
      out.push({
        filename,
        uri,
        sizeBytes: info.exists && 'size' in info && typeof info.size === 'number' ? info.size : 0,
      });
    }
    return out;
  } catch (e) {
    console.info('[download] listing failed', String(e));
    return [];
  }
}

/** Remove every direct download (logout / account switch on a shared device). */
export async function clearDirectDownloads(): Promise<void> {
  invalidateAsyncGeneration();
  await FileSystem.deleteAsync(DOWNLOAD_DIR, { idempotent: true }).catch(() => undefined);
}

export async function deleteDirectDownload(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
}

export async function shareDirectDownload(uri: string, title: string): Promise<void> {
  if (Platform.OS === 'android') {
    const contentUri = await FileSystem.getContentUriAsync(uri).catch(() => uri);
    await Share.share({ message: `${title}\n${contentUri}`, title }).catch(() => {});
    return;
  }
  await Share.share({ url: uri, message: title }).catch(() => {});
}
