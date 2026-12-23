'use client';

import { useEffect, useRef } from 'react';
import { usePlayer } from '../player';

interface SpectrumVisualizerProps {
  barCount?: number;
  height?: number;
  color?: string;
}

/**
 * Live WebAudio frequency spectrum visualizer.
 * Reads real FFT bins from `AnalyserNode` when the audio graph is active,
 * and falls back to a smooth harmonic pulse when playing via a CORS-opaque stream.
 */
export function SpectrumVisualizer({
  barCount = 24,
  height = 38,
  color = 'var(--accent)',
}: SpectrumVisualizerProps) {
  const { state, getFrequencyData } = usePlayer();
  const barsRef = useRef<Array<HTMLDivElement | null>>([]);
  const binsRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(32));

  useEffect(() => {
    let raf = 0;
    let phase = 0;
    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const tick = () => {
      const playing = state.playing;
      const hasLive = playing && getFrequencyData(binsRef.current);
      phase += 0.14;

      for (let i = 0; i < barCount; i += 1) {
        const el = barsRef.current[i];
        if (!el) continue;
        let level = 0.08;
        if (playing) {
          if (hasLive) {
            const binIdx = Math.min(binsRef.current.length - 1, Math.floor((i / barCount) * 20));
            level = Math.max(0.1, binsRef.current[binIdx]! / 255);
          } else {
            // Subtle harmonic wave fallback when WebAudio analyser is bypassed.
            const wave = Math.sin(phase + i * 0.55) * 0.35 + Math.cos(phase * 1.4 - i * 0.3) * 0.25;
            level = Math.max(0.12, Math.min(0.95, 0.42 + wave));
          }
        }
        el.style.transform = `scaleY(${level.toFixed(3)})`;
        el.style.opacity = playing ? '0.92' : '0.35';
      }

      if (playing && !reducedMotion) raf = window.requestAnimationFrame(tick);
    };

    tick();
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [barCount, getFrequencyData, state.playing]);

  return (
    <div
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        gap: 3,
        height,
        width: '100%',
        padding: '2px 0',
      }}
    >
      {Array.from({ length: barCount }, (_, i) => (
        <div
          key={i}
          ref={(el) => {
            barsRef.current[i] = el;
          }}
          style={{
            flex: 1,
            maxWidth: 8,
            height: '100%',
            borderRadius: 999,
            background: color,
            transformOrigin: 'bottom',
            transform: 'scaleY(0.1)',
            opacity: 0.35,
            transition: 'transform 70ms linear, opacity 200ms ease',
          }}
        />
      ))}
    </div>
  );
}
