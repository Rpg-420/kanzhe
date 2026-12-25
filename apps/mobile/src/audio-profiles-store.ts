/**
 * Per-device audio route profile store (Bluetooth / Wired AUX / Speaker)
 * so EQ, Bass Boost, and Spatial Reverb auto-adapt when switching headphones,
 * car Bluetooth, or phone speakers.
 */
import * as FileSystem from 'expo-file-system';

export type AudioRouteType = 'bluetooth' | 'wired' | 'speaker';
export type EqPresetKey = 'flat' | 'bass' | 'pop' | 'vocal' | 'classic';
export type ReverbPresetKey = 'none' | 'smallroom' | 'mediumhall' | 'largehall';

export interface RouteAudioProfile {
  eqPreset: EqPresetKey;
  eqBands: number[];
  bassBoost: boolean;
  reverb: ReverbPresetKey;
}

const PROFILE_FILE = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ''}audio_route_profiles.json`;

const DEFAULTS: Record<AudioRouteType, RouteAudioProfile> = {
  // Bluetooth (headphones and car kits) must never start with an aggressive
  // bass curve or Bass Boost: on car speakers that clips and sounds harsh.
  bluetooth: { eqPreset: 'flat', eqBands: [0, 0, 0, 0, 0], bassBoost: false, reverb: 'none' },
  wired: { eqPreset: 'flat', eqBands: [0, 0, 0, 0, 0], bassBoost: false, reverb: 'none' },
  speaker: { eqPreset: 'flat', eqBands: [0, 0, 0, 0, 0], bassBoost: false, reverb: 'none' },
};

let cache: Partial<Record<AudioRouteType, RouteAudioProfile>> | null = null;

async function loadAll(): Promise<Partial<Record<AudioRouteType, RouteAudioProfile>>> {
  if (cache) return cache;
  try {
    const info = await FileSystem.getInfoAsync(PROFILE_FILE);
    if (info.exists) {
      const raw = await FileSystem.readAsStringAsync(PROFILE_FILE);
      const parsed = JSON.parse(raw) as Partial<Record<AudioRouteType, RouteAudioProfile>>;
      if (parsed && typeof parsed === 'object') {
        cache = parsed;
        return cache;
      }
    }
  } catch { /* ignore */ }
  cache = {};
  return cache;
}

export async function getRouteAudioProfile(route: AudioRouteType): Promise<RouteAudioProfile> {
  const all = await loadAll();
  return all[route] ?? DEFAULTS[route];
}

export async function saveRouteAudioProfile(route: AudioRouteType, profile: RouteAudioProfile): Promise<void> {
  const all = await loadAll();
  const next = { ...all, [route]: profile };
  cache = next;
  try {
    await FileSystem.writeAsStringAsync(PROFILE_FILE, JSON.stringify(next));
  } catch { /* ignore */ }
}
