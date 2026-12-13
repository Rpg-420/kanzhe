/**
 * The real equaliser: the service's audio-session effect, driven from settings.
 *
 * The bands are the device's own (5 on most phones, each with a centre
 * frequency and a millibel range), so nothing here invents a layout. Levels are
 * stored in millibels, the platform's unit (100 mb = 1 dB), and presets are a
 * gain curve evaluated per band frequency.
 *
 * Off Android (or on a device without the effect) `eqInfo()` is null and every
 * call is a no-op, so the UI can render from the same code everywhere.
 */
import { eqInfo, eqSetBand, eqSetEnabled, type EqualizerInfo } from './nativeAudio';
import { getAppSettings, subscribeAppSettings, updateAppSettings } from './settings-store';

export type { EqualizerInfo };

export const MB_PER_DB = 100;

/** A short Persian label for a band, by its centre frequency. */
export function bandLabel(freqHz: number): string {
  if (freqHz < 120) return 'بم';
  if (freqHz < 500) return 'باس';
  if (freqHz < 2000) return 'میان';
  if (freqHz < 6000) return 'وضوح';
  return 'زیر';
}

export interface EqPreset {
  id: string;
  label: string;
  /** Gain in dB for a band at this frequency. */
  gainDb: (freqHz: number) => number;
}

/** Smooth-ish curves, evaluated per real band frequency. */
export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', label: 'تخت', gainDb: () => 0 },
  { id: 'bass', label: 'باس', gainDb: (f) => (f < 200 ? 7 : f < 800 ? 3 : 0) },
  { id: 'vocal', label: 'ووکال', gainDb: (f) => (f >= 800 && f <= 4000 ? 5 : f < 800 ? -1 : 0) },
  { id: 'rock', label: 'راک', gainDb: (f) => (f < 200 ? 5 : f < 2000 ? -2 : 5) },
];

/** Clamp a level to what the device's effect accepts. */
export function clampLevel(info: EqualizerInfo, levelMb: number): number {
  return Math.max(info.minMb, Math.min(info.maxMb, Math.round(levelMb)));
}

/**
 * Push the saved settings into the service's equaliser.
 *
 * Called at boot, after every settings change and after a track loads (the
 * service may only come up with the first track). A no-op when the effect is
 * not there yet.
 */
export async function applyEqualizerSettings(): Promise<void> {
  const info = await eqInfo();
  if (!info) return;
  const s = getAppSettings();
  await eqSetEnabled(s.eqEnabled);
  const levels = s.eqLevels;
  if (levels && levels.length === info.bands.length) {
    for (let i = 0; i < levels.length; i += 1) {
      await eqSetBand(i, clampLevel(info, levels[i]));
    }
  }
}

/**
 * Apply the stored equaliser once at startup and again whenever the settings
 * change. Safe to call more than once: only the first subscription is kept.
 */
let subscribed = false;
export function initEqualizer(): void {
  void applyEqualizerSettings();
  if (subscribed) return;
  subscribed = true;
  subscribeAppSettings(() => void applyEqualizerSettings());
}

/** A preset as a full set of band levels for the device's layout. */
export function presetLevels(info: EqualizerInfo, preset: EqPreset): number[] {
  return info.bands.map((b) => clampLevel(info, preset.gainDb(b.freqHz) * MB_PER_DB));
}

/** Store and apply one preset. */
export async function applyPreset(info: EqualizerInfo, preset: EqPreset): Promise<void> {
  const levels = presetLevels(info, preset);
  await updateAppSettings({ eqEnabled: true, eqLevels: levels });
}

/** Store and apply a single band's level. */
export async function setBandLevel(info: EqualizerInfo, index: number, levelMb: number): Promise<void> {
  const stored = getAppSettings().eqLevels;
  const base = stored?.length === info.bands.length ? stored : info.bands.map((b) => b.levelMb);
  const levels = base.map((lvl, i) => (i === index ? clampLevel(info, levelMb) : lvl));
  await updateAppSettings({ eqLevels: levels });
}
