'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';

interface T { id: string; title: string; artistName: string; duration: number }
interface Deck {
  audio: React.RefObject<HTMLAudioElement | null>;
  trackId: string;
  cue: number | null;
  loopStart: number | null;
  loopEnd: number | null;
  loopOn: boolean;
  rate: number;
}
const card: React.CSSProperties = { padding: 16, borderRadius: 16, border: '1px solid var(--border)', background: 'var(--surface, var(--card))' };
const btn: React.CSSProperties = { padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'inherit', cursor: 'pointer' };
const fmt = (s: number) => `${Math.floor((s || 0) / 60)}:${String(Math.floor((s || 0) % 60)).padStart(2, '0')}`;

function DeckPanel({ label, deck, tracks }: { label: string; deck: Deck; tracks: T[] }) {
  const audio = deck.audio.current;
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState(deck.trackId);
  const [, bump] = useState(0);
  const [volume, setVolume] = useState(0.85);
  useEffect(() => {
    const el = deck.audio.current; if (!el) return;
    el.volume = volume;
  }, [volume, deck.audio]);
  useEffect(() => {
    const el = deck.audio.current; if (!el) return;
    const onTime = () => {
      setPos(el.currentTime);
      if (deck.loopOn && deck.loopStart !== null && deck.loopEnd !== null && el.currentTime >= deck.loopEnd && deck.loopEnd > deck.loopStart + 0.2) {
        el.currentTime = deck.loopStart;
      }
    };
    const onPlay = () => setPlaying(true); const onPause = () => setPlaying(false);
    el.addEventListener('timeupdate', onTime); el.addEventListener('play', onPlay); el.addEventListener('pause', onPause);
    return () => { el.removeEventListener('timeupdate', onTime); el.removeEventListener('play', onPlay); el.removeEventListener('pause', onPause); };
  }, [deck]);
  return (
    <section style={card}>
      <h2 style={{ marginTop: 0 }}>Deck {label}</h2>
      <audio ref={deck.audio} preload="none" src={selected ? `/api/v1/stream/${encodeURIComponent(selected)}` : undefined} style={{ width: '100%' }} controls />
      <p style={{ color: 'var(--muted)', fontSize: 13 }}>{selected ? `${fmt(pos)} / ${fmt(audio?.duration || 0)}` : 'ترکی را انتخاب کن'}</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={selected} onChange={(e) => { const el = deck.audio.current; const v = e.target.value; deck.trackId = v; setSelected(v); if (el) { el.src = v ? `/api/v1/stream/${encodeURIComponent(v)}` : ''; el.load(); } }} style={{ ...btn, minWidth: 180 }}>
          <option value="">انتخاب ترک…</option>
          {tracks.map((t) => <option key={t.id} value={t.id}>{t.artistName} - {t.title}</option>)}
        </select>
        <button type="button" style={btn} onClick={() => { const el = deck.audio.current; if (!el) return; if (playing) el.pause(); else void el.play(); }}>{playing ? 'توقف' : 'پخش'}</button>
        <button type="button" style={btn} onClick={() => { const el = deck.audio.current; if (el) { deck.cue = el.currentTime; bump((n) => n + 1); } }}>Set Cue</button>
        <button type="button" style={btn} onClick={() => { const el = deck.audio.current; if (el && deck.cue !== null) el.currentTime = deck.cue; }}>Cue</button>
        <button type="button" style={btn} onClick={() => { const el = deck.audio.current; if (el) { deck.loopStart = el.currentTime; bump((n) => n + 1); } }}>A</button>
        <button type="button" style={btn} onClick={() => { const el = deck.audio.current; if (el) { deck.loopEnd = el.currentTime; bump((n) => n + 1); } }}>B</button>
        <button type="button" style={btn} onClick={() => { deck.loopOn = !deck.loopOn; bump((n) => n + 1); }}>{deck.loopOn ? 'Loops ON' : 'Loops OFF'}</button>
        <label style={{ fontSize: 12 }}>Tempo {Math.round(deck.rate * 100)}% <input type="range" min={0.8} max={1.2} step={0.01} value={deck.rate} onChange={(e) => { deck.rate = Number(e.target.value); const el = deck.audio.current; if (el) el.playbackRate = deck.rate; }} /></label>
        <label style={{ fontSize: 12 }}>Volume <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} /></label>
      </div>
      <p style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 0 }}>
        Cue: {deck.cue !== null ? fmt(deck.cue) : '—'} · Loop: {deck.loopStart !== null ? fmt(deck.loopStart) : '—'} → {deck.loopEnd !== null ? fmt(deck.loopEnd) : '—'} {deck.loopOn ? '(فعال)' : ''}
      </p>
    </section>
  );
}

export default function DjPage() {
  const { data, status, error, retry } = useResource<{ tracks: T[]; total: number }>('/archive?sort=recent&limit=50&offset=0');
  const tracks = data?.tracks ?? [];
  const refA = useRef<HTMLAudioElement | null>(null);
  const refB = useRef<HTMLAudioElement | null>(null);
  const [crossfade, setCrossfade] = useState(0.5);
  const deckARef = useRef<Deck>({ audio: refA, trackId: '', cue: null, loopStart: null, loopEnd: null, loopOn: false, rate: 1 });
  const deckBRef = useRef<Deck>({ audio: refB, trackId: '', cue: null, loopStart: null, loopEnd: null, loopOn: false, rate: 1 });
  const deckA = deckARef.current;
  const deckB = deckBRef.current;
  useEffect(() => {
    if (refA.current) refA.current.volume = 0.85 * (1 - crossfade);
    if (refB.current) refB.current.volume = 0.85 * crossfade;
  }, [crossfade]);
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">حالت دی‌جی (آزمایشی)</h1>
        <Link href="/" className="jm-ctl">بازگشت به پلیر</Link>
      </div>
      <p style={{ color: 'var(--muted)' }}>دو دک پخش هم‌زمان، کراس‌فیدر، کیوپوینت، لوپ A–B و تنظیم تمپو برای میکس دستی.</p>
      {!data ? <ResourceMessage status={status} error={error} retry={retry} /> : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
            <DeckPanel label="A" deck={deckA} tracks={tracks} />
            <DeckPanel label="B" deck={deckB} tracks={tracks} />
          </div>
          <section style={{ ...card, marginTop: 12 }}>
            <label>کراس‌فیدر A ←→ B: <input type="range" min={0} max={1} step={0.01} value={crossfade} onChange={(e) => setCrossfade(Number(e.target.value))} style={{ width: '100%' }} /></label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              <button type="button" style={btn} onClick={() => { void refA.current?.play(); void refB.current?.play(); }}>پخش هم‌زمان هر دو</button>
              <button type="button" style={btn} onClick={() => { refA.current?.pause(); refB.current?.pause(); }}>توقف هر دو</button>
              <button type="button" style={btn} onClick={() => setCrossfade(0.5)}>ریست کراس‌فیدر</button>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
