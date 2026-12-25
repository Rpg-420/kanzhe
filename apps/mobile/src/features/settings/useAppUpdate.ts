/**
 * In-app update check and APK install for the Android build.
 */
import { useCallback, useEffect, useState } from 'react';
import { Linking, NativeModules, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { apiUrl } from '../../config';
import { APP_VERSION_CODE } from '../../version';

export interface AppUpdate {
  versionName: string;
  downloadUrl: string;
  releaseNotes?: string;
  sha256?: string | null;
}

export interface AppUpdateState {
  availableUpdate: AppUpdate | null;
  dismissUpdate: () => void;
  updateBusy: boolean;
  updateProgress: number | null;
  updateError: string;
  installInAppUpdate: () => Promise<void>;
}

export function useAppUpdate(serverReady: boolean): AppUpdateState {
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdate | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState('');

  useEffect(() => {
    if (!serverReady || Platform.OS !== 'android') return;
    let active = true;
    void (async () => {
      try {
        const installedCode: number = await NativeModules.KanzheMedia?.getAppVersionCode?.().catch(() => APP_VERSION_CODE) ?? APP_VERSION_CODE;
        const r = await fetch(apiUrl('/api/v1/app/version'));
        if (!r.ok || !active) return;
        const d = (await r.json()) as { android?: { versionCode?: number; versionName?: string; downloadUrl?: string; releaseNotes?: string; sha256?: string | null } };
        const a = d?.android;
        if (a && (a.versionCode ?? 0) > installedCode && a.downloadUrl) {
          setAvailableUpdate({
            versionName: a.versionName ?? '',
            downloadUrl: a.downloadUrl,
            releaseNotes: a.releaseNotes,
            sha256: a.sha256 ?? null,
          });
        }
      } catch { /* ignore offline update check */ }
    })();
    return () => { active = false; };
  }, [serverReady]);

  const installInAppUpdate = useCallback(async () => {
    if (Platform.OS !== 'android' || !availableUpdate || updateBusy) return;
    setUpdateBusy(true);
    setUpdateProgress(0);
    setUpdateError('');
    try {
      const targetUri = `${FileSystem.cacheDirectory ?? FileSystem.documentDirectory}kanzhe-update.apk`;
      const downloader = FileSystem.createDownloadResumable(
        availableUpdate.downloadUrl,
        targetUri,
        {},
        (prog) => {
          if (prog.totalBytesExpectedToWrite > 0) {
            const pct = Math.min(100, Math.round((prog.totalBytesWritten / prog.totalBytesExpectedToWrite) * 100));
            setUpdateProgress(pct);
          }
        },
      );
      const res = await downloader.downloadAsync();
      if (!res?.uri) throw new Error('download failed');
      setUpdateProgress(100);
      if (NativeModules.KanzheMedia?.installApk) {
        // Native verifies package, signer certificate and SHA-256 before
        // handing the file to the system installer.
        await NativeModules.KanzheMedia.installApk(res.uri, availableUpdate.sha256 ?? '');
      } else {
        await Linking.openURL(availableUpdate.downloadUrl);
      }
    } catch {
      setUpdateError('خطا در دانلود درون‌برنامه‌ای؛ باز کردن مرورگر...');
      void Linking.openURL(availableUpdate.downloadUrl);
    } finally {
      setUpdateBusy(false);
    }
  }, [availableUpdate, updateBusy]);

  return {
    availableUpdate,
    dismissUpdate: () => setAvailableUpdate(null),
    updateBusy,
    updateProgress,
    updateError,
    installInAppUpdate,
  };
}
