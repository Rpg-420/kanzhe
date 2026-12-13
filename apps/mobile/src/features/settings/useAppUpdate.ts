/**
 * In-app update check and APK install for the Android build.
 */
import { useCallback, useEffect, useState } from 'react';
import { Linking, NativeModules } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { apiUrl } from '../../config';
import { APP_VERSION_CODE } from '../../version';

export interface AppUpdate {
  versionName: string;
  downloadUrl: string;
  releaseNotes?: string;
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
    if (!serverReady) return;
    let active = true;
    void (async () => {
      try {
        const installedCode: number = await NativeModules.JamioMedia?.getAppVersionCode?.().catch(() => APP_VERSION_CODE) ?? APP_VERSION_CODE;
        const r = await fetch(apiUrl('/api/v1/app/version'));
        if (!r.ok || !active) return;
        const d = (await r.json()) as { android?: { versionCode?: number; versionName?: string; downloadUrl?: string; releaseNotes?: string } };
        const a = d?.android;
        if (a && (a.versionCode ?? 0) > installedCode && a.downloadUrl) {
          setAvailableUpdate({
            versionName: a.versionName ?? '',
            downloadUrl: a.downloadUrl,
            releaseNotes: a.releaseNotes,
          });
        }
      } catch { /* ignore offline update check */ }
    })();
    return () => { active = false; };
  }, [serverReady]);

  const installInAppUpdate = useCallback(async () => {
    if (!availableUpdate || updateBusy) return;
    setUpdateBusy(true);
    setUpdateProgress(0);
    setUpdateError('');
    try {
      const targetUri = `${FileSystem.cacheDirectory ?? FileSystem.documentDirectory}jamio-update.apk`;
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
      if (NativeModules.JamioMedia?.installApk) {
        await NativeModules.JamioMedia.installApk(res.uri);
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
