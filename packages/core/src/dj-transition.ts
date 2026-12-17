/**
 * DJ transition and smart automix planner.
 * Pure and dependency-free: models tempo matching and harmonic Camelot wheel transitions.
 */

export interface TrackAudioProfile {
  duration: number;
  bpm?: number;
  key?: string; // Camelot format e.g. "8A", "8B", "9A"
}

export interface DjTransitionPlan {
  mixInPoint: number;
  crossfadeDuration: number;
  tempoRatio: number;
  harmonicMatch: boolean;
  curve: 'equal_power' | 'linear';
}

/** Standard Camelot wheel keys (1A-12A for minor, 1B-12B for major). */
const CAMELOT_RE = /^([1-9]|1[0-2])([AB])$/i;

/** Check harmonic compatibility according to the Camelot wheel. */
export function areKeysCompatible(keyA?: string | null, keyB?: string | null): boolean {
  if (!keyA || !keyB) return true; // neutral compatibility when key is unknown
  const mA = CAMELOT_RE.exec(keyA.trim());
  const mB = CAMELOT_RE.exec(keyB.trim());
  if (!mA || !mB) return false;

  const numA = Number(mA[1]);
  const letterA = mA[2].toUpperCase();
  const numB = Number(mB[1]);
  const letterB = mB[2].toUpperCase();

  // Same key & scale
  if (numA === numB && letterA === letterB) return true;
  // Relative major/minor transition (e.g. 8A to 8B)
  if (numA === numB && letterA !== letterB) return true;
  // Adjacent harmonic key around the 12-hour clock (e.g. 8A to 7A or 9A, with 12 to 1 wrap)
  if (letterA === letterB) {
    const diff = Math.abs(numA - numB);
    return diff === 1 || diff === 11;
  }
  // Diagonal energy-boost move: adjacent number with the letter flipped (8A → 9B / 7B).
  const diff = Math.abs(numA - numB);
  if (diff === 1 || diff === 11) return true;
  return false;
}

/** Plan a smooth DJ transition between two tracks. */
export function planDjTransition(
  trackA: TrackAudioProfile,
  trackB: TrackAudioProfile,
  options: { crossfadeSeconds?: number } = {},
): DjTransitionPlan {
  const defaultFade = 6;
  const rawFade = typeof options.crossfadeSeconds === 'number' && Number.isFinite(options.crossfadeSeconds)
    ? options.crossfadeSeconds
    : defaultFade;
  const durationA = Number.isFinite(trackA.duration) && trackA.duration > 0 ? trackA.duration : 1;
  // A fade can never outlast the outgoing track (`Math.max(1, NaN)` used to be NaN).
  const crossfadeDuration = Math.min(12, Math.max(1, rawFade), durationA);
  const mixInPoint = Math.max(0, durationA - crossfadeDuration);

  const bpmA = trackA.bpm && trackA.bpm > 40 && trackA.bpm < 240 ? trackA.bpm : 120;
  const bpmB = trackB.bpm && trackB.bpm > 40 && trackB.bpm < 240 ? trackB.bpm : 120;
  const tempoRatio = Math.round((bpmB / bpmA) * 1000) / 1000;

  const harmonicMatch = areKeysCompatible(trackA.key, trackB.key);

  return {
    mixInPoint,
    crossfadeDuration,
    tempoRatio,
    harmonicMatch,
    curve: 'equal_power',
  };
}
