/**
 * Audio preferences — the shape the player persists to localStorage.
 *
 * The parsing/sanitising side is pure (kept here, unit-tested); the reading and
 * writing wrappers that touch `window`/`localStorage` stay in the web app.
 * Anything the browser can hand back — old shapes, hand-edited JSON, `NaN` —
 * must produce a playable, in-range preference set, never throw.
 */

export interface EqBands {
  low: number;
  mid: number;
  high: number;
}

export const EQ_FLAT: EqBands = { low: 0, mid: 0, high: 0 };

/** Curated EQ presets across musical styles and listening environments. */
export const EQ_PRESETS: Record<string, EqBands> = {
  flat: EQ_FLAT,
  bass_boost: { low: 7, mid: 1, high: -1 },
  vocal: { low: -2, mid: 5, high: 3 },
  rock: { low: 5, mid: -1, high: 4 },
  pop: { low: 2, mid: 4, high: 2 },
  acoustic: { low: 3, mid: 2, high: 4 },
  electronic: { low: 6, mid: 0, high: 5 },
};
export type EqPresetName = keyof typeof EQ_PRESETS;

/** The EQ is a ±12 dB three-band shelf/peak chain; anything outside is noise. */
export const EQ_BAND_LIMIT = 12;

/** Crossfade choices the player offers when none are supplied by the UI. */
export const DEFAULT_CROSSFADE_CHOICES = [0, 2, 4, 6, 8, 12] as const;

/** The appearance options. `default` is the dark palette; `oled` is pure black. */
export const THEMES = ['default', 'oled'] as const;
export type ThemePref = (typeof THEMES)[number];
export const DEFAULT_THEME: ThemePref = 'default';

export const GRAPHIC_EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export type GraphicEqBands = [number, number, number, number, number, number, number, number, number, number];
export const DEFAULT_GRAPHIC_EQ: GraphicEqBands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export interface AudioPrefs {
  crossfade: number;
  eqOn: boolean;
  bands: EqBands;
  graphicBands?: GraphicEqBands;
  spatialAudio?: boolean;
  /** Loudness normalisation — on unless the listener turned it off. */
  normalise: boolean;
  /** Palette choice; anything unrecognised (or older saved prefs) is `default`. */
  theme: ThemePref;
}

export const DEFAULT_AUDIO_PREFS: AudioPrefs = {
  crossfade: 0,
  eqOn: false,
  bands: EQ_FLAT,
  graphicBands: DEFAULT_GRAPHIC_EQ,
  spatialAudio: false,
  normalise: true,
  theme: DEFAULT_THEME,
};

/** Coerce any value to a finite band gain inside ±EQ_BAND_LIMIT. */
export const clampEqBand = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(EQ_BAND_LIMIT, Math.max(-EQ_BAND_LIMIT, n));
};

/**
 * Validate an untrusted value (parsed JSON) into playable audio prefs.
 * Never throws: every malformed branch falls back to a safe default.
 */
export function sanitizeAudioPrefs(
  raw: unknown,
  crossfadeChoices: readonly number[] = DEFAULT_CROSSFADE_CHOICES,
): AudioPrefs {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return DEFAULT_AUDIO_PREFS;
  const prefs = raw as Record<string, unknown>;
  const crossfade = Number(prefs.crossfade);
  const bandsRaw = typeof prefs.bands === 'object' && prefs.bands !== null ? (prefs.bands as Record<string, unknown>) : {};
  return {
    crossfade: crossfadeChoices.includes(crossfade) ? crossfade : 0,
    eqOn: prefs.eqOn === true,
    // Absent (older saved prefs) means "on": normalisation is the default.
    normalise: prefs.normalise !== false,
    // An older save has no `theme`, a hand-edited one may hold anything: only
    // the two known palettes survive, everything else is the default.
    theme: THEMES.includes(prefs.theme as ThemePref) ? (prefs.theme as ThemePref) : DEFAULT_THEME,
    spatialAudio: prefs.spatialAudio === true,
    graphicBands: Array.isArray(prefs.graphicBands) && prefs.graphicBands.length === 10
      ? (prefs.graphicBands.map(clampEqBand) as GraphicEqBands)
      : DEFAULT_GRAPHIC_EQ,
    bands: {
      low: clampEqBand(bandsRaw.low),
      mid: clampEqBand(bandsRaw.mid),
      high: clampEqBand(bandsRaw.high),
    },
  };
}
