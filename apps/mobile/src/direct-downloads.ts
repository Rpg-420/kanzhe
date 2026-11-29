/**
 * Direct MP3 Download manager (separate from in-app offline cache pins).
 * Saves clean .mp3 files into FileSystem.documentDirectory + 'downloads/'
 * so listeners can play or export/share them directly on the device.
 */
import * as FileSystem from 'expo-file-system';
import { Share } from 'react-native';
import type { Track } from '@jamiomusic/core';
import { absoluteUrl } from './config';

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
  await FileSystem.makeDirectoryAsync(DOWNLOAD_DIR, { intermediates: true });
  const safeName = `${track.artistName}-${track.title}`
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 80);
  const dest = `${DOWNLOAD_DIR}${safeName}-${track.id.slice(0, 6)}.mp3`;
  const url = absoluteUrl(track.streamUrl);
  const result = await FileSystem.downloadAsync(url, dest, { headers });
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
    throw new Error(`HTTP ${result.status}`);
  }
  return result.uri;
}

export async function listDirectDownloads(): Promise<DirectDownloadEntry[]> {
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
  } catch {
    return [];
  }
}

export async function deleteDirectDownload(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
}

export async function shareDirectDownload(uri: string, title: string): Promise<void> {
  await Share.share({ url: uri, message: title }).catch(() => {});
}
