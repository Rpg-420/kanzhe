'use client';

/**
 * Sound panel — crossfade length and the three-band equaliser.
 *
 * Both controls are preferences, not session state: they are read once on mount
 * by the player provider and written back to localStorage on every change, so a
 * listener gets the same sound on the next visit without the server knowing.
 */
import { useEffect, useState } from 'react';
import type { MessageKey } from '@jamiomusic/core';
import { CROSSFADE_CHOICES, usePlayer } from './player';
import { EQ_RANGE, type EqBands } from './audio-graph';
import { useLocale } from './i18n';
import { IconHeadphones, IconInfinity } from './components/Icons';

const BANDS: Array<{ key: keyof EqBands; label: MessageKey }> = [
  { key: 'low', label: 'eqLow' },
  { key: 'mid', label: 'eqMid' },
  { key: 'high', label: 'eqHigh' },
];

/** Shaping presets — gentle moves, because a 12 dB shelf distorts cheap streams. */
const PRESETS: Array<{ key: MessageKey; bands: EqBands }> = [
  { key: 'eqFlat', bands: { low: 0, mid: 0, high: 0 } },
  { key: 'eqBassBoost', bands: { low: 5, mid: -1, high: 1 } },
  { key: 'eqVocal', bands: { low: -3, mid: 4, high: 1 } },
  { key: 'eqBright', bands: { low: -1, mid: 0, high: 5 } },
  { key: 'eqRock', bands: { low: 5, mid: -1, high: 4 } },
  { key: 'eqPop', bands: { low: 2, mid: 4, high: 2 } },
  { key: 'eqAcoustic', bands: { low: 3, mid: 2, high: 4 } },
];

const sameBands = (a: EqBands, b: EqBands): boolean =>
  a.low === b.low && a.mid === b.mid && a.high === b.high;

/** One fader moved, the curve otherwise untouched. */
const withBand = (bands: EqBands, key: keyof EqBands, value: number): EqBands => ({
  low: key === 'low' ? value : bands.low,
  mid: key === 'mid' ? value : bands.mid,
  high: key === 'high' ? value : bands.high,
});

export function SoundPanel() {
  const { t, num } = useLocale();
  const {
    crossfade, setCrossfade, gapless, setGapless, eqOn, setEqOn, eqBands, setEqBands,
    normaliseOn, setNormalise, theme, setTheme, endlessRadio, setEndlessRadio, spatialOn, setSpatialOn,
  } = usePlayer();
  /** The sliders are disabled until the graph exists, so say so once it is on. */
  const [eqWorks, setEqWorks] = useState(true);
  /** Persian digits for a signed decibel value, e.g. «+۴ dB». */
  const db = (value: number): string =>
    `${value > 0 ? '+' : value < 0 ? '-' : ''}${num(Math.abs(value))} dB`;

  useEffect(() => setEqWorks(Boolean(window.AudioContext || 'webkitAudioContext' in window)), []);

  return (
    <section style={panel} aria-labelledby="sound-heading">
      <h2 id="sound-heading" style={heading}>{t('soundTitle')}</h2>

      <div style={group}>
        <label style={label} htmlFor="jm-crossfade">{t('crossfade')}</label>
        <select
          id="jm-crossfade"
          value={crossfade}
          onChange={(e) => setCrossfade(Number(e.target.value))}
          style={select}
        >
          {CROSSFADE_CHOICES.map((seconds) => (
            <option key={seconds} value={seconds}>
              {seconds === 0 ? t('crossfadeOff') : `${num(seconds)}s`}
            </option>
          ))}
        </select>
        <p style={hint}>{t('crossfadeHint')}</p>
      </div>

      <p style={hint}>{t('gaplessHint')}</p>
      <label style={{ ...label, display: 'flex', gap: 8, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={gapless}
          onChange={(e) => setGapless(e.target.checked)}
          aria-label={t('gaplessExact')}
        />
        {t('gaplessExact')}
      </label>

      <div style={group}>
        {/* Loudness normalisation shares the Web Audio chain with the EQ; the
            preference is remembered per browser and on by default. */}
        <button
          type="button"
          onClick={() => setNormalise(!normaliseOn)}
          aria-pressed={normaliseOn}
          style={normaliseOn ? { ...toggle, color: 'var(--accent)', borderColor: 'var(--accent)' } : toggle}
        >
          {t('normalise')}
        </button>
        <p style={hint}>{t('normaliseHint')}</p>
      </div>

      <div style={group}>
        {/* Appearance sits next to the sound switches: both are per-browser
            preferences the player restores on the next visit. OLED only swaps
            colour tokens, so nothing on the page moves. */}
        <button
          type="button"
          onClick={() => setTheme(theme === 'oled' ? 'default' : 'oled')}
          aria-pressed={theme === 'oled'}
          style={theme === 'oled' ? { ...toggle, color: 'var(--accent)', borderColor: 'var(--accent)' } : toggle}
        >
          {t('oledTheme')}
        </button>
        <p style={hint}>{t('oledThemeHint')}</p>
      </div>

      <div style={group}>
        <button
          type="button"
          onClick={() => setEqOn(!eqOn)}
          aria-pressed={eqOn}
          disabled={!eqWorks}
          style={eqOn ? { ...toggle, color: 'var(--accent)', borderColor: 'var(--accent)' } : toggle}
        >
          {t('equalizer')}
        </button>
        <p style={hint}>{eqWorks ? t('equalizerHint') : t('eqUnavailable')}</p>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              disabled={!eqOn || !eqWorks}
              onClick={() => setEqBands(preset.bands)}
              style={sameBands(eqBands, preset.bands) && eqOn
                ? { ...chip, color: 'var(--accent)', borderColor: 'var(--accent)' }
                : chip}
            >
              {t(preset.key)}
            </button>
          ))}
        </div>

        {BANDS.map((band) => (
          <div key={band.key} style={bandRow}>
            <label style={{ ...label, minWidth: 72 }} htmlFor={`jm-eq-${band.key}`}>{t(band.label)}</label>
            {/* The fader runs left = cut, right = boost even in RTL, so its own
                direction is pinned to LTR like any other meter. */}
            <input
              id={`jm-eq-${band.key}`}
              type="range"
              min={EQ_RANGE.min}
              max={EQ_RANGE.max}
              step={EQ_RANGE.step}
              value={eqBands[band.key]}
              disabled={!eqOn || !eqWorks}
              onChange={(e) => setEqBands(withBand(eqBands, band.key, Number(e.target.value)))}
              aria-valuetext={db(eqBands[band.key])}
              style={{ ...fader, direction: 'ltr' }}
            />
            <span style={{ ...value, opacity: eqOn ? 1 : 0.45 }}>{db(eqBands[band.key])}</span>
          </div>
        ))}
      </div>

      <div style={{ ...group, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setSpatialOn(!spatialOn)}
            aria-pressed={spatialOn}
            disabled={!eqWorks}
            style={spatialOn ? { ...toggle, color: 'var(--accent)', borderColor: 'var(--accent)' } : toggle}
          >
            <IconHeadphones size={16} /> صدای سه‌بعدی (Spatial)
          </button>
          <button
            type="button"
            onClick={() => setEndlessRadio(!endlessRadio)}
            aria-pressed={endlessRadio}
            style={endlessRadio ? { ...toggle, color: 'var(--accent)', borderColor: 'var(--accent)' } : toggle}
          >
            <IconInfinity size={16} /> رادیو هوشمند بی‌پایان
          </button>
        </div>
        <p style={hint}>
          میانبرهای صفحه‌کلید: Space (پخش/توقف) · ←/→ (۱۰ ثانیه) · Shift+N/P (بعدی/قبلی) · M (بی‌صدا)
        </p>
      </div>
    </section>
  );
}

const panel: React.CSSProperties = {
  background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 14,
  padding: 16, display: 'flex', flexDirection: 'column', gap: 12,
};
const heading: React.CSSProperties = { margin: 0, fontSize: 16, fontWeight: 700 };
const group: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };
const label: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: 'var(--muted)' };
const hint: React.CSSProperties = { margin: 0, fontSize: 12, color: 'var(--muted)', lineHeight: 1.6 };
const select: React.CSSProperties = {
  alignSelf: 'flex-start', background: 'var(--bg)', color: 'var(--fg)',
  border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontFamily: 'inherit',
};
const toggle: React.CSSProperties = {
  alignSelf: 'flex-start', background: 'transparent', color: 'var(--fg)',
  border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px',
  cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
};
const chip: React.CSSProperties = {
  background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)',
  borderRadius: 999, padding: '4px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12,
};
const bandRow: React.CSSProperties = { display: 'flex', gap: 10, alignItems: 'center' };
const fader: React.CSSProperties = { flex: 1, minWidth: 120, accentColor: 'var(--accent)' };
const value: React.CSSProperties = {
  fontSize: 12, color: 'var(--muted)', minWidth: 58, textAlign: 'end', fontVariantNumeric: 'tabular-nums',
};
