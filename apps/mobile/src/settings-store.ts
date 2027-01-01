/**
 * Unified mobile app settings store persisted in SecureStore.
 */
import * as SecureStore from 'expo-secure-store';
import { DEFAULT_FONT_ID, isFontId, type FontId } from './ui/fonts';

const SETTINGS_KEY = 'jm_app_settings_v1';

export type AudioQuality = '128' | '192' | '320';
export type CrossfadeSec = 0 | 2 | 4 | 6;
export type ThemeMode = 'dark' | 'oled' | 'light';
export type PaletteId = 'crimson' | 'teal' | 'violet' | 'sunset' | 'rose' | 'ocean' | 'emerald';

export interface AppSettings {
  wifiQuality: AudioQuality;
  cellularQuality: AudioQuality;
  crossfadeSec: CrossfadeSec;
  autoPlayEndless: boolean;
  autoCarMode: boolean;
  offlineOnly: boolean;
  showLyricsOnCover: boolean;
  themeMode: ThemeMode;
  paletteId: PaletteId;
  kidPin: string | null;
  /** Real equaliser (the service's audio-session effect); off = untouched audio. */
  eqEnabled: boolean;
  /** Per-band levels in millibels for the device's own bands; null = flat. */
  eqLevels: number[] | null;
  /** Interface font family; applied on next app start (loaded under canonical keys). */
  fontFamily: FontId;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  wifiQuality: '320',
  cellularQuality: '192',
  crossfadeSec: 2,
  autoPlayEndless: true,
  autoCarMode: true,
  offlineOnly: false,
  showLyricsOnCover: true,
  themeMode: 'dark',
  paletteId: 'crimson',
  kidPin: null,
  eqEnabled: false,
  eqLevels: null,
  fontFamily: DEFAULT_FONT_ID,
};

let cached: AppSettings = { ...DEFAULT_APP_SETTINGS };
const listeners = new Set<() => void>();

export function getAppSettings(): AppSettings {
  return cached;
}

export function subscribeAppSettings(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export async function loadAppSettings(): Promise<AppSettings> {
  try {
    const raw = await SecureStore.getItemAsync(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      cached = { ...DEFAULT_APP_SETTINGS, ...parsed };
      if (!isFontId(cached.fontFamily)) cached.fontFamily = DEFAULT_FONT_ID;
    }
  } catch { /* ignore */ }
  return cached;
}

export async function updateAppSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  if (patch.kidPin !== undefined && patch.kidPin !== cached.kidPin && cached.kidPin) {
    const { kidUnlockFresh, clearKidUnlock } = await import('./kid-lock');
    if (!kidUnlockFresh()) throw new Error('Current parental PIN verification required');
    clearKidUnlock();
  }
  cached = { ...cached, ...patch };
  for (const fn of listeners) fn();
  try {
    await SecureStore.setItemAsync(SETTINGS_KEY, JSON.stringify(cached));
  } catch { /* ignore */ }
  return cached;
}
