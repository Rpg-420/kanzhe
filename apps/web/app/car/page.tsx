'use client';

/**
 * Car Mode — minimal, high-contrast, distraction-free player designed for driving.
 * Huge touch targets, screen wake-lock, and simplified navigation.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { formatDuration } from '@jamiomusic/core';
import { usePlayer, usePlayerPosition } from '../player';
import { useLocale } from '../i18n';
import { SpectrumVisualizer } from '../components/SpectrumVisualizer';
import { IconForward15, IconNext, IconPause, IconPlay, IconPrev, IconRewind15, IconClose, IconCheck } from '../components/Icons';

export default function CarModePage() {
  const { current, state, toggle, next, prev, skipBy } = usePlayer();
  const position = usePlayerPosition();
  const { locale, t: tr, num } = useLocale();
  const [wakeLocked, setWakeLocked] = useState(false);

  // Request screen wake lock so the driver's display does not sleep, and take
  // it again whenever the tab becomes visible (the browser drops it on hide).
  useEffect(() => {
    type Sentinel = {
      release: () => Promise<void>;
      addEventListener?: (type: string, listener: () => void) => void;
    };
    let sentinel: Sentinel | null = null;
    let disposed = false;
    const requestLock = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const wakeLock = (navigator as unknown as { wakeLock?: { request: (type: string) => Promise<Sentinel> } }).wakeLock;
        if (!wakeLock) return;
        const lock = await wakeLock.request('screen');
        if (disposed) {
          await lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
        lock.addEventListener?.('release', () => setWakeLocked(false));
        setWakeLocked(true);
      } catch {
        setWakeLocked(false);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void requestLock();
    };
    void requestLock();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void sentinel?.release().catch(() => undefined);
    };
  }, []);

  const duration = current?.duration ?? 0;
  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;

  return (
    <main
      id="main"
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--fg)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '24px 20px 40px',
        boxSizing: 'border-box',
        userSelect: 'none',
      }}
    >
      {/* Header bar: Exit car mode & WakeLock indicator */}
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Link
          href="/"
          style={{
            color: 'var(--muted)',
            fontSize: '1.1rem',
            textDecoration: 'none',
            padding: '10px 16px',
            border: '1px solid var(--border)',
            borderRadius: '999px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 44,
          }}
        >
          <IconClose size={18} />
          {locale === 'fa' ? 'خروج از حالت رانندگی' : 'Exit car mode'}
        </Link>
        {wakeLocked && (
          <span style={{ fontSize: '0.85rem', color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <IconCheck size={16} />
            {locale === 'fa' ? 'صفحه روشن' : 'Screen on'}
          </span>
        )}
      </header>

      {/* Center content: Cover & Track metadata */}
      <section style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', margin: '20px 0' }}>
        <div style={{ position: 'relative', width: 220, height: 220, marginBottom: 24, borderRadius: 18, overflow: 'hidden', boxShadow: '0 8px 30px rgba(0,0,0,0.8)' }}>
          <Image
            src={current?.coverUrl || '/icon.svg'}
            alt=""
            fill
            unoptimized
            style={{ objectFit: 'cover' }}
          />
        </div>

        <h1 style={{ fontSize: '2rem', fontWeight: 800, margin: '0 0 10px', lineHeight: 1.2, maxWidth: '90%' }}>
          {current?.title || (locale === 'fa' ? 'هیچ ترانه‌ای در حال پخش نیست' : 'Nothing playing')}
        </h1>
        <p style={{ fontSize: '1.3rem', color: 'var(--muted)', margin: 0, fontWeight: 500 }}>
          {current?.artistName || 'Kanzhe Radio'}
        </p>

        {/* Live WebAudio Spectrum Visualizer */}
        <div style={{ width: '100%', maxWidth: 420, marginTop: 18 }}>
          <SpectrumVisualizer barCount={28} height={42} />
        </div>

        {/* Big Progress line & duration */}
        <div style={{ width: '100%', maxWidth: 450, marginTop: 24 }}>
          <div style={{ width: '100%', height: 10, background: 'var(--border)', borderRadius: 999, overflow: 'hidden' }}>
            <div style={{ width: `${progressPercent}%`, height: '100%', background: 'var(--accent)', transition: 'width 250ms linear' }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: '1.1rem', color: 'var(--muted)', direction: 'ltr' }}>
            <span>{formatDuration(position, locale)}</span>
            <span>{formatDuration(duration, locale)}</span>
          </div>
        </div>
      </section>

      {/* Bottom controls: Giant Touch Buttons */}
      <footer style={{ display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'center', width: '100%', maxWidth: 500, margin: '0 auto' }}>
        {/* Main transport row */}
        <div style={{ display: 'flex', justifyContent: 'space-around', alignItems: 'center', width: '100%', gap: 16 }}>
          {/* Previous Track */}
          <button
            type="button"
            onClick={prev}
            aria-label={tr('previous')}
            style={{
              width: 80,
              height: 80,
              borderRadius: 999,
              background: 'var(--card)',
              border: '2px solid var(--border)',
              color: 'var(--fg)',
              fontSize: '1.8rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <IconPrev size={30} />
          </button>

          {/* Giant Play/Pause */}
          <button
            type="button"
            onClick={toggle}
            aria-label={state.playing ? tr('pause') : tr('play')}
            style={{
              width: 105,
              height: 105,
              borderRadius: 999,
              background: 'var(--accent)',
              border: 'none',
              color: 'var(--on-accent)',
              fontSize: '2.6rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 4px 20px rgba(29, 185, 163, 0.35)',
            }}
          >
            {state.playing ? <IconPause size={38} /> : <IconPlay size={38} />}
          </button>

          {/* Next Track */}
          <button
            type="button"
            onClick={next}
            aria-label={tr('next')}
            style={{
              width: 80,
              height: 80,
              borderRadius: 999,
              background: 'var(--card)',
              border: '2px solid var(--border)',
              color: 'var(--fg)',
              fontSize: '1.8rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <IconNext size={30} />
          </button>
        </div>

        {/* Secondary quick-seek buttons */}
        <div style={{ display: 'flex', gap: 24, justifyContent: 'center', width: '100%' }}>
          <button
            type="button"
            onClick={() => skipBy(-15)}
            style={{
              flex: 1,
              maxWidth: 160,
              padding: '12px',
              borderRadius: 12,
              background: 'var(--card)',
              border: '1px solid var(--border)',
              color: 'var(--fg)',
              fontSize: '1rem',
              fontWeight: 600,
              cursor: 'pointer',
              fontFamily: 'inherit',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              minHeight: 48,
            }}
          >
            <IconRewind15 size={20} />
            {locale === 'fa' ? `${num(15)} ثانیه به عقب` : `Back ${num(15)}s`}
          </button>
          <button
            type="button"
            onClick={() => skipBy(15)}
            style={{
              flex: 1,
              maxWidth: 160,
              padding: '12px',
              borderRadius: 12,
              background: 'var(--card)',
              border: '1px solid var(--border)',
              color: 'var(--fg)',
              fontSize: '1rem',
              fontWeight: 600,
              cursor: 'pointer',
              fontFamily: 'inherit',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              minHeight: 48,
            }}
          >
            <IconForward15 size={20} />
            {locale === 'fa' ? `${num(15)} ثانیه به جلو` : `Forward ${num(15)}s`}
          </button>
        </div>
      </footer>
    </main>
  );
}
