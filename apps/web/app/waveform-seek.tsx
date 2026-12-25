'use client';

/**
 * The seek bar with a waveform behind it.
 *
 * One control, not two: the `<input type=range>` is still the real slider - it
 * keeps focus, keyboard stepping, screen-reader semantics and the click/drag
 * maths - and the canvas on top is `aria-hidden` decoration with
 * `pointer-events: none`, so every gesture lands on the input exactly as before.
 *
 * The strip is painted from the 200 bins the API stores (`waveformColumns` is
 * the pure geometry). While they load we draw a flat placeholder; when the
 * track has no measure (404/503) the canvas disappears and the plain slider is
 * all that is left - a missing waveform is not an error worth a message.
 */
import { useEffect, useRef, useState } from 'react';
import { WAVEFORM_MIN_BAR_HEIGHT, waveformColumns } from '@kanzhe/core';
import { usePlayer, usePlayerPosition } from './player';
import { useWaveform } from './waveform-cache';

/** Device pixel ratio, capped: a 4× phone screen does not need a 4× canvas. */
const MAX_DPR = 3;
const FADE_MS = 180;

export function WaveformSeekBar({ trackId, max, label, height = 30, style }: {
  trackId: string;
  max: number;
  label: string;
  height?: number;
  style?: React.CSSProperties;
}) {
  const position = usePlayerPosition();
  const { seek } = usePlayer();
  const { bins, status } = useWaveform(trackId);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [width, setWidth] = useState(0);
  const [revealed, setRevealed] = useState(false);

  const top = max > 0 ? max : 100;
  const progress = max > 0 ? Math.min(1, Math.max(0, position / max)) : 0;
  const drawable = status === 'loading' || status === 'ready';

  // Follow the element's width: a rotating phone or a resized window changes the
  // column count, and a stretched bitmap would blur the peaks.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => setWidth(canvas.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [drawable]);

  // Draw (and redraw on every playhead tick - 200 rects are cheap).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !drawable) return;
    const dpr = Math.min(typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1, MAX_DPR);
    const cssWidth = Math.max(1, width || canvas.clientWidth || 1);
    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const styles = typeof window === 'undefined' ? null : getComputedStyle(canvas);
    const rootStyles = typeof window === 'undefined' ? null : getComputedStyle(document.documentElement);
    const accent = styles?.getPropertyValue('--accent').trim()
      || rootStyles?.getPropertyValue('--accent').trim()
      || (typeof window === 'undefined' ? '' : getComputedStyle(document.body).color);
    const muted = styles?.getPropertyValue('--muted').trim()
      || rootStyles?.getPropertyValue('--muted').trim()
      || (typeof window === 'undefined' ? '' : getComputedStyle(document.body).color);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, height);

    if (!bins) {
      // Still loading: one flat line, the same height as a silent bin.
      ctx.fillStyle = muted;
      ctx.globalAlpha = 0.6;
      ctx.fillRect(0, height - WAVEFORM_MIN_BAR_HEIGHT, cssWidth, WAVEFORM_MIN_BAR_HEIGHT);
      ctx.globalAlpha = 1;
      return;
    }

    const columns = waveformColumns(bins, cssWidth, height, progress, {
      minHeight: WAVEFORM_MIN_BAR_HEIGHT,
      gap: cssWidth / bins.length > 2 ? 1 : 0,
    });
    // RTL pages play the strip right-to-left: the first bin sits on the right
    // and the played bins grow leftward, matching the range input's direction.
    const rtl = styles?.direction === 'rtl';
    // Two passes: one fill per colour, so a 200-bar strip costs two draw calls
    // instead of 200 state changes.
    for (const played of [false, true]) {
      ctx.fillStyle = played ? accent : muted;
      for (const column of columns) {
        if (column.played !== played) continue;
        const x = rtl ? cssWidth - column.x - column.width : column.x;
        ctx.fillRect(x, column.y, column.width, column.height);
      }
    }
  }, [bins, drawable, height, progress, width]);

  // Fade in once the real shape is there - unless the listener asked for less
  // motion, in which case it appears instantly (globals.css also zeroes it).
  useEffect(() => {
    if (status !== 'ready') {
      setRevealed(false);
      return;
    }
    const reduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setRevealed(true);
      return;
    }
    const frame = requestAnimationFrame(() => setRevealed(true));
    return () => cancelAnimationFrame(frame);
  }, [status, bins]);

  // No waveform: keep the bar exactly as it was before this feature existed.
  if (!drawable) {
    return (
      <input
        type="range"
        min={0}
        max={top}
        value={Math.min(position, top)}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label={label}
        style={style}
      />
    );
  }

  return (
    <div className="jm-seek" style={{ ...style, position: 'relative', height }}>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          insetInline: 0,
          top: 0,
          width: '100%',
          height,
          pointerEvents: 'none',
          borderRadius: 6,
          opacity: status === 'ready' && !revealed ? 0 : 1,
          transition: `opacity ${FADE_MS}ms ease`,
        }}
      />
      <input
        type="range"
        min={0}
        max={top}
        value={Math.min(position, top)}
        onChange={(e) => seek(Number(e.target.value))}
        aria-label={label}
        style={{ position: 'relative', width: '100%', height, margin: 0, background: 'transparent' }}
      />
    </div>
  );
}
