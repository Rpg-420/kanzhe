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

/** Band gains in decibels, −12 dB … +12 dB. */
export interface EqBands {
  low: number;
  mid: number;
  high: number;
}

export const EQ_FLAT: EqBands = { low: 0, mid: 0, high: 0 };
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
}

export class AudioFx {
  private ctx: AudioContext | null = null;
  private chain: Chain | null = null;
  /** One tap per element — a second `createMediaElementSource` on the same element throws. */
  private taps = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();
  /** Where the bands were last set, so a re-enable does not lose the curve. */
  private bands: EqBands = EQ_FLAT;
  private engaged = false;

  constructor(private readonly elements: HTMLAudioElement[]) {}

  get enabled(): boolean {
    return this.engaged;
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
        low.connect(mid);
        mid.connect(high);
        high.connect(ctx.destination);
        this.chain = { low, mid, high };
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

  /** Silence the curve; the taps stay wired because unplugging them mutes the deck. */
  disable(): void {
    if (!this.chain) return;
    this.bands = EQ_FLAT;
    this.apply(EQ_FLAT, false);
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
