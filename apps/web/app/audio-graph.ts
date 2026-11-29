'use client';

/**
 * audio-graph — the equaliser in front of the decks.
 *
 * The graph is only built when the listener turns the equaliser on: once a
 * media element is handed to `createMediaElementSource` its output can never
 * return to the element, so the default playback path is left exactly as it is.
 * After that first enable, "off" means a transparent chain (0 dB on every band)
 * rather than an unhook, because a disconnected source is silence, not bypass.
 *
 * This only works because streams come from the API proxy: a cross-origin media
 * element without CORS headers is a tainted source, and a tainted source routed
 * through Web Audio outputs silence.
 */

// The band shape (gains in decibels, −12 dB … +12 dB) and flat preset live in
// core, tested alongside the prefs sanitizer; re-exported here so existing
// import sites keep working.
import { EQ_FLAT, EQ_PRESETS, type EqBands, type EqPresetName } from '@jamiomusic/core';

export { EQ_FLAT, EQ_PRESETS, type EqBands, type EqPresetName };

export const EQ_RANGE = { min: -12, max: 12, step: 1 };

/** Frequency centres: a shelf below the vocal range, a presence peak, an airy shelf. */
const LOW_HZ = 140;
const MID_HZ = 1100;
const HIGH_HZ = 5200;

type AudioContextCtor = new () => AudioContext;

function contextCtor(): AudioContextCtor | null {
  const w = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

interface Chain {
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  /** Loudness trim, after the bands so a boost cannot push the trim over the peak. */
  trim: GainNode;
  /** Subtle Haas stereo ambience path for 3D Spatial Audio mode. */
  spatialDelay: DelayNode;
  spatialGain: GainNode;
  /** Real-time FFT spectrum analyser for visualizers in NowPlaying and /car. */
  analyser: AnalyserNode;
}

export class AudioFx {
  private ctx: AudioContext | null = null;
  private chain: Chain | null = null;
  /** One tap per element — a second `createMediaElementSource` on the same element throws. */
  private taps = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();
  /** Where the bands were last set, so a re-enable does not lose the curve. */
  private bands: EqBands = EQ_FLAT;
  /** The loudness factor the player wants, 1 when nothing is to be applied. */
  private loudness = 1;
  /** Temporary ducking multiplier (e.g. 0.25 during AI DJ voiceover). */
  private duckFactor = 1;
  private spatial = false;
  private engaged = false;

  constructor(private readonly elements: HTMLAudioElement[]) {}

  get enabled(): boolean {
    return this.engaged;
  }

  /** The factor currently applied (1 = untouched). */
  get appliedGain(): number {
    return this.loudness;
  }

  /**
   * The context backing the graph, once built. Buffer sources for the gapless
   * path must be created here — a node cannot be connected across contexts —
   * so both features share one audio clock while the graph is engaged.
   */
  get context(): AudioContext | null {
    return this.ctx;
  }

  /**
   * Head of the effect chain, or null while the graph is disengaged. A decoded
   * source connected here passes through the bands and the loudness trim; with
   * no input node the caller connects straight to `ctx.destination`.
   */
  get inputNode(): AudioNode | null {
    return this.engaged && this.chain ? this.chain.low : null;
  }

  /**
   * Route the decks through the equaliser. Returns false when Web Audio is
   * unavailable, so the caller can keep the plain playback path.
   */
  enable(bands: EqBands = this.bands): boolean {
    const Ctor = contextCtor();
    if (!Ctor) return false;
    try {
      this.ctx ??= new Ctor();
      const ctx = this.ctx;
      if (!this.chain) {
        const low = ctx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = LOW_HZ;
        const mid = ctx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = MID_HZ;
        mid.Q.value = 0.9;
        const high = ctx.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = HIGH_HZ;
        // The trim sits last: normalisation is a level, not a tone control, and
        // applying it after the bands keeps the clamp in loudness.ts honest.
        const trim = ctx.createGain();
        trim.gain.value = this.loudness * this.duckFactor;
        const spatialDelay = ctx.createDelay(0.05);
        spatialDelay.delayTime.value = 0.011;
        const spatialGain = ctx.createGain();
        spatialGain.gain.value = this.spatial ? 0.22 : 0;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.78;
        low.connect(mid);
        mid.connect(high);
        high.connect(trim);
        trim.connect(analyser);
        trim.connect(spatialDelay);
        spatialDelay.connect(spatialGain);
        spatialGain.connect(analyser);
        analyser.connect(ctx.destination);
        this.chain = { low, mid, high, trim, spatialDelay, spatialGain, analyser };
      }
      for (const el of this.elements) {
        let tap = this.taps.get(el);
        if (!tap) {
          tap = ctx.createMediaElementSource(el);
          this.taps.set(el, tap);
        }
        tap.connect(this.chain.low);
      }
      this.engaged = true;
      this.bands = bands;
      this.apply(bands, false);
      this.unlock();
      return true;
    } catch {
      this.engaged = false;
      return false;
    }
  }

  /**
   * Set the loudness trim. Stored even while the graph is off, so the value is
   * already right the moment the equaliser (or normalisation) engages it.
   */
  setGain(factor: number, smooth = true): void {
    this.loudness = Number.isFinite(factor) && factor > 0 ? factor : 1;
    const chain = this.chain;
    const ctx = this.ctx;
    if (!chain || !ctx || !this.engaged) return;
    const target = this.loudness * this.duckFactor;
    if (smooth) chain.trim.gain.setTargetAtTime(target, ctx.currentTime, 0.02);
    else chain.trim.gain.value = target;
  }

  /** Smoothly duck or restore volume (used by AI DJ TTS voiceover). */
  setDuck(active: boolean): void {
    this.duckFactor = active ? 0.25 : 1;
    const chain = this.chain;
    const ctx = this.ctx;
    if (!chain || !ctx || !this.engaged) return;
    chain.trim.gain.setTargetAtTime(this.loudness * this.duckFactor, ctx.currentTime, 0.05);
  }

  /** Enable/disable subtle 3D Spatial stereo widening. */
  setSpatial(on: boolean): void {
    this.spatial = on;
    const chain = this.chain;
    const ctx = this.ctx;
    if (!chain || !ctx || !this.engaged) return;
    chain.spatialGain.gain.setTargetAtTime(on ? 0.22 : 0, ctx.currentTime, 0.04);
  }

  /** Fill `target` with live FFT frequency bins (0..255). Returns false if graph is disengaged. */
  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.engaged || !this.chain) return false;
    this.chain.analyser.getByteFrequencyData(target);
    return true;
  }

  /** Silence the curve; the taps stay wired because unplugging them mutes the deck. */
  disable(): void {
    if (!this.chain) return;
    this.bands = EQ_FLAT;
    this.loudness = 1;
    this.apply(EQ_FLAT, false);
    // The chain stays in the signal path, so the trim must really go back to 1 —
    // a pending ramp from `setTargetAtTime` would otherwise keep running.
    const gain = this.chain.trim.gain;
    const ctx = this.ctx;
    if (ctx) {
      gain.cancelScheduledValues(ctx.currentTime);
      gain.setValueAtTime(1, ctx.currentTime);
    } else {
      gain.value = 1;
    }
    this.engaged = false;
  }

  setBands(bands: EqBands): void {
    this.bands = bands;
    if (this.chain && this.engaged) this.apply(bands, true);
  }

  /** A browser may park the context until a gesture — every play() should nudge it. */
  unlock(): void {
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => undefined);
  }

  /**
   * Release the Web Audio graph. Called once when the player provider really
   * unmounts (app teardown, not route navigation): disconnecting the taps and
   * filters first keeps the decoder from holding an alive context open, then the
   * context itself is closed. Safe to call more than once.
   */
  dispose(): void {
    const chain = this.chain;
    if (chain) {
      for (const node of [chain.low, chain.mid, chain.high, chain.trim, chain.spatialDelay, chain.spatialGain, chain.analyser]) {
        try { node.disconnect(); } catch { /* already disconnected */ }
      }
      this.chain = null;
    }
    for (const el of this.elements) {
      const tap = this.taps.get(el);
      if (tap) { try { tap.disconnect(); } catch { /* already disconnected */ } }
    }
    this.taps = new WeakMap();
    this.engaged = false;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }

  private apply(bands: EqBands, smooth: boolean): void {
    const chain = this.chain;
    const ctx = this.ctx;
    if (!chain || !ctx) return;
    const at = ctx.currentTime;
    for (const [node, gain] of [[chain.low, bands.low], [chain.mid, bands.mid], [chain.high, bands.high]] as const) {
      if (smooth) node.gain.setTargetAtTime(gain, at, 0.02);
      else node.gain.value = gain;
    }
  }
}
