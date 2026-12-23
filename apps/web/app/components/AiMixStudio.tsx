'use client';

import { useState } from 'react';
import type { Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, field, sectionTitle, surface } from '@jamiomusic/ui';
import { API } from '../api';
import { useLocale } from '../i18n';
import { usePlayer } from '../player';
import { TrackCard } from './TrackCard';
import { IconCar, IconCheck, IconCoffee, IconDumbbell, IconMic, IconParty, IconPlay, IconRadio, IconSparkles } from './Icons';

interface AiMixResponse {
  prompt: string;
  analysis: {
    mood: string;
    genre: string | null;
    isClassicEra: boolean;
  };
  title: string;
  description: string;
  tracks: Track[];
  count: number;
}

interface DjSpeechResponse {
  script: string;
  energyLevel: 'high' | 'medium' | 'mellow';
  estimatedDurationSec: number;
}

// `prompt` is request text sent to the analyser; `labelKey` is the visible chip.
const PRESET_PROMPTS = [
  { Icon: IconDumbbell, labelKey: 'aiMixPresetGym', prompt: 'آهنگ‌های پر انرژی و ریتمیک برای ورزش و باشگاه' },
  { Icon: IconCoffee, labelKey: 'aiMixPresetFocus', prompt: 'موسیقی بی‌کلام و ملایم برای تمرکز مطالعه و کار' },
  { Icon: IconCar, labelKey: 'aiMixPresetDrive', prompt: 'موزیک‌های شاد و خاطره‌انگیز برای سفر و جاده' },
  { Icon: IconRadio, labelKey: 'aiMixPresetNostalgia', prompt: 'آهنگ‌های قدیمی و خاطره‌انگیز دهه ۶۰ و ۷۰' },
  { Icon: IconParty, labelKey: 'aiMixPresetParty', prompt: 'موزیک‌های شاد و بیس‌دار برای دورهمی و رقص' },
] as const;

export function AiMixStudio({
  token,
  onPlayTracks,
  currentTrack,
}: {
  token: string | null;
  onPlayTracks: (tracks: Track[], startTrack?: Track) => void;
  currentTrack?: { title?: string; artistName?: string } | null;
}) {
  const { t: tr, num, locale } = useLocale();
  const { duckAudio } = usePlayer();
  const [prompt, setPrompt] = useState('');
  /** Two dials that shape every request: how hard, and how familiar. */
  const [energy, setEnergy] = useState(62);
  const [familiarity, setFamiliarity] = useState(40);
  const [loading, setLoading] = useState(false);
  const [mix, setMix] = useState<AiMixResponse | null>(null);
  const [djSpeech, setDjSpeech] = useState<DjSpeechResponse | null>(null);
  const [loadingDj, setLoadingDj] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [mixError, setMixError] = useState('');

  async function generateMix(customPrompt?: string) {
    const text = (customPrompt ?? prompt).trim();
    if (!text) return;
    setLoading(true);
    setDjSpeech(null);
    setSaveSuccess(false);
    setSaveError('');
    setMixError('');
    try {
      const res = await fetch(`${API}/api/v1/ai/prompt-playlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The dials are part of what the analyser reads: they are words about
        // the request, not a client-side filter that pretends to have worked.
        body: JSON.stringify({
          prompt: locale === 'fa'
            ? `${text}؛ با انرژی حدود ${energy}٪ و ${familiarity >= 50 ? 'ترک‌های آشنا' : 'کشف‌های تازه'} (آشنایی ${familiarity}٪)`
            : `${text}; energy about ${energy}% and ${familiarity >= 50 ? 'familiar tracks' : 'new discoveries'} (familiarity ${familiarity}%)`,
          limit: 12,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as AiMixResponse;
        setMix(data);
      } else {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setMixError(data?.error ?? tr('aiMixFailed'));
      }
    } catch {
      setMixError(tr('aiMixServerError'));
    } finally {
      setLoading(false);
    }
  }

  async function fetchDjIntro() {
    if (!mix || mix.tracks.length === 0) return;
    setLoadingDj(true);
    try {
      const nextTrack = mix.tracks[0];
      const params = new URLSearchParams({
        currentTrackTitle: currentTrack?.title ?? '',
        currentArtist: currentTrack?.artistName ?? '',
        nextTrackTitle: nextTrack?.title ?? '',
        nextArtist: nextTrack?.artistName ?? '',
        mood: mix.analysis.mood,
      });
      const res = await fetch(`${API}/api/v1/ai/dj-intro?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as DjSpeechResponse;
        setDjSpeech(data);
        // Speak DJ intro via Web Speech API while smoothly ducking background music.
        if (typeof window !== 'undefined' && 'speechSynthesis' in window && data.script) {
          try {
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(data.script);
            utter.lang = 'fa-IR';
            utter.rate = 0.98;
            const voices = window.speechSynthesis.getVoices();
            const faVoice = voices.find((v) => v.lang.toLowerCase().startsWith('fa'));
            if (faVoice) utter.voice = faVoice;
            let restored = false;
            const restore = () => {
              if (restored) return;
              restored = true;
              duckAudio(false);
            };
            utter.onstart = () => duckAudio(true);
            utter.onend = restore;
            utter.onerror = restore;
            duckAudio(true);
            window.speechSynthesis.speak(utter);
            window.setTimeout(restore, Math.max(4000, (data.estimatedDurationSec + 3) * 1000));
          } catch {
            duckAudio(false);
          }
        }
      } else {
        setMixError(tr('aiMixDjFailed'));
      }
    } catch {
      setMixError(tr('aiMixDjFailed'));
    } finally {
      setLoadingDj(false);
    }
  }

  async function saveAsPlaylist() {
    if (!token || !mix || mix.tracks.length === 0) return;
    setSaveError('');
    const trackIds = mix.tracks.map((track) => track.id);
    const signature = trackIds.join(',');
    const storageKey = 'jm_ai_mix_pending_save';
    type PendingSave = { playlistId: string; remaining: string[]; signature: string };
    const readPending = (): PendingSave | null => {
      try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as PendingSave;
        return parsed && typeof parsed.playlistId === 'string' && Array.isArray(parsed.remaining)
          && parsed.signature === signature ? parsed : null;
      } catch { return null; }
    };
    const writePending = (pending: PendingSave | null) => {
      try {
        if (pending) localStorage.setItem(storageKey, JSON.stringify(pending));
        else localStorage.removeItem(storageKey);
      } catch { /* storage blocked: this attempt still runs */ }
    };
    try {
      let pending = readPending();
      let createdNow = false;
      if (!pending) {
        const res = await fetch(`${API}/api/v1/playlists`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            title: mix.title,
            description: mix.description,
            isPublic: false,
          }),
        });
        if (!res.ok) {
          setSaveError(tr('aiMixPlaylistCreateFailed'));
          return;
        }
        const data = (await res.json()) as { playlist: { id: string } };
        pending = { playlistId: data.playlist.id, remaining: [...trackIds], signature };
        writePending(pending);
        createdNow = true;
      }
      // Sequential inserts keep the Mix order deterministic; progress is saved
      // after every track so a failed save can be resumed without duplicating
      // the playlist or the already-added rows.
      while (pending.remaining.length > 0) {
        const trackId = pending.remaining[0]!;
        const r = await fetch(`${API}/api/v1/playlists/${pending.playlistId}/items`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ trackId }),
        }).catch(() => null);
        if (!r?.ok) break;
        pending = { ...pending, remaining: pending.remaining.slice(1) };
        writePending(pending.remaining.length > 0 ? pending : null);
      }
      if (pending.remaining.length === 0) {
        writePending(null);
        setSaveSuccess(true);
      } else {
        setSaveError(tr('aiMixNotAdded', { n: num(pending.remaining.length) }));
        if (createdNow && pending.remaining.length === trackIds.length) {
          setSaveError(tr('aiMixAddFailed'));
        }
      }
    } catch {
      setSaveError(tr('aiMixPlaylistSaveError'));
    }
  }

  return (
    <section style={card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12 }}>
        <h2 style={{ ...h2, margin: 0, display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, lineHeight: 1.45 }}>
          <IconSparkles size={18} />
          <span>{tr('aiMixTitle')}</span>
        </h2>
        <span style={{ fontSize: 12, color: 'var(--accent)', background: 'color-mix(in srgb, var(--warning) 12%, transparent)', padding: '2px 8px', borderRadius: 12, whiteSpace: 'nowrap', flexShrink: 0 }}>
          {tr('aiMixBadge')}
        </span>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {PRESET_PROMPTS.map((p) => {
          const PresetIcon = p.Icon;
          return (
            <button
              key={p.labelKey}
              type="button"
              className="jm-mix-preset"
              onClick={() => {
                setPrompt(p.prompt);
                void generateMix(p.prompt);
              }}
              style={{
                ...btnGhost,
                fontSize: 12,
                padding: '4px 10px',
                borderRadius: 16,
                border: prompt === p.prompt ? '1px solid var(--accent)' : '1px solid var(--border)',
                color: prompt === p.prompt ? 'var(--accent)' : 'inherit',
              }}
            >
              <PresetIcon size={16} /> {tr(p.labelKey)}
            </button>
          );
        })}
      </div>

      <div className="jm-mix" style={{ marginBottom: 12 }}>
        <h3>{tr('aiMixHeading')}</h3>
        <p>{tr('aiMixIntro')}</p>
        <div className="jm-mix-slider-row">
          <label htmlFor="mix-energy">{tr('aiMixEnergy')}</label>
          <span className="num" aria-live="polite">{num(energy)}٪</span>
        </div>
        <input
          id="mix-energy"
          className="jm-mix-range"
          type="range"
          min={0}
          max={100}
          value={energy}
          onChange={(e) => setEnergy(Number(e.target.value))}
          aria-label={tr('aiMixEnergyA11y')}
        />
        <div className="jm-mix-slider-row">
          <label htmlFor="mix-familiar">{tr('aiMixFamiliarity')}</label>
          <span className="num" aria-live="polite">{num(familiarity)}٪</span>
        </div>
        <input
          id="mix-familiar"
          className="jm-mix-range"
          type="range"
          min={0}
          max={100}
          value={familiarity}
          onChange={(e) => setFamiliarity(Number(e.target.value))}
          aria-label={tr('aiMixFamiliarityA11y')}
        />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void generateMix();
        }}
        style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16 }}
      >
        <input
          style={{ ...input, margin: 0, flex: 1 }}
          type="text"
          placeholder={tr('aiMixPlaceholder')}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button style={btn} className="jm-mix-submit" type="submit" disabled={loading || !prompt.trim()}>
          {loading ? tr('loading') : tr('aiMixGenerate')}
        </button>
      </form>

      {mixError && (
        <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12, margin: '0 0 10px' }}>
          {mixError}
        </p>
      )}

      {mix && (
        <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{mix.title}</div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{mix.description}</div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                style={btn}
                onClick={() => onPlayTracks(mix.tracks)}
              >
                <IconPlay size={14} /> {tr('aiMixPlayTracks', { n: num(mix.tracks.length) })}
              </button>
              <button
                type="button"
                style={btnGhost}
                disabled={loadingDj}
                onClick={() => void fetchDjIntro()}
              >
                <IconMic size={16} /> {loadingDj ? tr('loading') : tr('aiMixDjSpeech')}
              </button>
              {token && (
                <button
                  type="button"
                  style={btnGhost}
                  disabled={saveSuccess}
                  onClick={() => void saveAsPlaylist()}
                >
                  {saveSuccess ? <><IconCheck size={14} /> {tr('aiMixSaved')}</> : tr('aiMixSaveLibrary')}
                </button>
              )}
            </div>
          </div>

          {saveError && (
            <div style={{ color: 'var(--danger)', fontSize: 12, marginBottom: 10 }}>
              {saveError}
            </div>
          )}

          {djSpeech && (
            <div className="jm-ai-dj-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--accent)', fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
                <span><IconRadio size={16} /> {tr('aiMixDjRadio')}</span>
                <span>·</span>
                <span style={{ color: 'var(--muted)', fontWeight: 400 }}>{tr('aiMixSeconds', { n: num(djSpeech.estimatedDurationSec) })}</span>
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--fg)' }}>
                {djSpeech.script}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {mix.tracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                onPlay={(t) => onPlayTracks(mix.tracks, t)}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const card: React.CSSProperties = { ...surface, padding: '16px 20px', marginBottom: 16, borderRadius: 12 };
const h2: React.CSSProperties = { ...sectionTitle, fontSize: 16 };
const btn: React.CSSProperties = { ...btnSolid, padding: '7px 16px', fontSize: 13 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 12px', fontSize: 13 };
const input: React.CSSProperties = { ...field, width: '100%' };
