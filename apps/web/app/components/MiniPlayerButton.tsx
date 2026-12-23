'use client';

import { useEffect, useRef, useState } from 'react';
import { btnGhost as btnGhostToken } from '@jamiomusic/ui';
import { usePlayer } from '../player';
import { IconTv } from './Icons';
import { useLocale } from '../i18n';

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  window?: Window | null;
}

function getPipApi(): DocumentPictureInPictureApi | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi };
  return w.documentPictureInPicture ?? null;
}

type GlyphKind = 'prev' | 'play' | 'pause' | 'next';

/** Build the same stroked SVG glyphs the main document uses (Icons.tsx geometry). */
function glyph(doc: Document, kind: GlyphKind): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  const filled = kind === 'play' || kind === 'pause';
  const attrs: Record<string, string> = {
    viewBox: '0 0 24 24', width: '16', height: '16',
    fill: filled ? 'currentColor' : 'none',
    stroke: filled ? 'none' : 'currentColor',
    'stroke-width': '1.85', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const add = (tag: string, shape: Record<string, string>) => {
    const el = doc.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(shape)) el.setAttribute(k, v);
    svg.appendChild(el);
  };
  if (kind === 'play') add('polygon', { points: '6 4 20 12 6 20 6 4' });
  if (kind === 'pause') {
    add('rect', { x: '6', y: '4', width: '4', height: '16', rx: '1' });
    add('rect', { x: '14', y: '4', width: '4', height: '16', rx: '1' });
  }
  if (kind === 'prev') {
    add('polygon', { points: '19 20 9 12 19 4 19 20', fill: 'currentColor' });
    add('line', { x1: '5', y1: '19', x2: '5', y2: '5' });
  }
  if (kind === 'next') {
    add('polygon', { points: '5 4 15 12 5 20 5 4', fill: 'currentColor' });
    add('line', { x1: '19', y1: '5', x2: '19', y2: '19' });
  }
  return svg;
}

export function MiniPlayerButton({ style }: { style?: React.CSSProperties }) {
  const { t: tr } = useLocale();
  const { current, state, toggle, next, prev } = usePlayer();
  const [supported, setSupported] = useState(false);
  const [open, setOpen] = useState(false);
  const pipWinRef = useRef<Window | null>(null);

  useEffect(() => {
    setSupported(Boolean(getPipApi()));
  }, []);

  // Keep PiP window content synced with current track and play/pause state
  useEffect(() => {
    const pipWin = pipWinRef.current;
    if (!pipWin || pipWin.closed) return;
    const doc = pipWin.document;
    const titleEl = doc.getElementById('jm-pip-title');
    const artistEl = doc.getElementById('jm-pip-artist');
    const coverEl = doc.getElementById('jm-pip-cover') as HTMLImageElement | null;
    const toggleBtn = doc.getElementById('jm-pip-toggle');
    if (titleEl) titleEl.textContent = current?.title || 'Radio Kanzhe';
    if (artistEl) artistEl.textContent = current?.artistName || '';
    if (coverEl) coverEl.src = current?.coverUrl || '/icon.svg';
    if (toggleBtn) toggleBtn.replaceChildren(glyph(doc, state.playing ? 'pause' : 'play'));
  }, [current, state.playing]);

  async function openMiniPlayer() {
    const pipApi = getPipApi();
    if (!pipApi) return;

    if (pipWinRef.current && !pipWinRef.current.closed) {
      pipWinRef.current.close();
      pipWinRef.current = null;
      setOpen(false);
      return;
    }

    try {
      const pipWin = await pipApi.requestWindow({ width: 340, height: 150 });
      pipWinRef.current = pipWin;
      setOpen(true);

      const doc = pipWin.document;
      doc.documentElement.dir = document.documentElement.dir || 'rtl';
      // The PiP document has no stylesheet of its own, so read the live tokens
      // from the app document instead of hard-coding a second palette here.
      const rootStyles = getComputedStyle(document.documentElement);
      const token = (name: string, fallback: string) => rootStyles.getPropertyValue(name).trim() || fallback;
      const pageColor = getComputedStyle(document.body).color;
      const bg = token('--bg', window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'Canvas' : 'CanvasText');
      const fg = token('--fg', pageColor);
      const muted = token('--muted', fg);
      const border = token('--border', bg);
      const accent = token('--accent', fg);
      const onAccent = token('--on-accent', bg);
      const font = getComputedStyle(document.body).fontFamily || 'inherit';
      doc.body.style.cssText = `margin:0;padding:12px;background:${bg};color:${fg};font-family:${font};display:flex;align-items:center;gap:12px;height:100vh;box-sizing:border-box;user-select:none;`;

      const img = doc.createElement('img');
      img.id = 'jm-pip-cover';
      img.src = current?.coverUrl || '/icon.svg';
      img.alt = '';
      img.style.cssText = `width:76px;height:76px;border-radius:10px;object-fit:cover;background:${border};flex-shrink:0;`;

      const info = doc.createElement('div');
      info.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;';

      const title = doc.createElement('div');
      title.id = 'jm-pip-title';
      title.textContent = current?.title || 'Radio Kanzhe';
      title.style.cssText = 'font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

      const artist = doc.createElement('div');
      artist.id = 'jm-pip-artist';
      artist.textContent = current?.artistName || '';
      artist.style.cssText = `font-size:12px;color:${muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:6px;`;

      const controls = doc.createElement('div');
      controls.style.cssText = 'display:flex;gap:8px;align-items:center;';

      const mkBtn = (label: string, kind: GlyphKind, primary = false) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-label', label);
        b.title = label;
        b.style.cssText = primary
          ? `display:inline-flex;align-items:center;justify-content:center;background:${accent};color:${onAccent};border:none;border-radius:999px;width:44px;height:44px;cursor:pointer;font-weight:700;`
          : `display:inline-flex;align-items:center;justify-content:center;background:transparent;color:${fg};border:1px solid ${border};border-radius:999px;width:44px;height:44px;cursor:pointer;`;
        b.appendChild(glyph(doc, kind));
        return b;
      };

      const prevBtn = mkBtn(tr('previous'), 'prev');
      prevBtn.onclick = () => prev();
      const toggleBtn = mkBtn(state.playing ? tr('pause') : tr('play'), state.playing ? 'pause' : 'play', true);
      toggleBtn.id = 'jm-pip-toggle';
      toggleBtn.onclick = () => toggle();
      const nextBtn = mkBtn(tr('next'), 'next');
      nextBtn.onclick = () => next();

      controls.append(prevBtn, toggleBtn, nextBtn);
      info.append(title, artist, controls);
      doc.body.append(img, info);

      pipWin.addEventListener('pagehide', () => {
        pipWinRef.current = null;
        setOpen(false);
      });
    } catch {
      setOpen(false);
    }
  }

  if (!supported || !current) return null;

  return (
    <button
      type="button"
      onClick={() => void openMiniPlayer()}
      aria-pressed={open}
      style={open ? { ...btnGhostToken, ...style, color: 'var(--accent)', borderColor: 'var(--accent)' } : { ...btnGhostToken, ...style }}
      title={tr('miniPlayerFloat')}
    >
      <IconTv size={15} /> {tr('miniPlayer')}
    </button>
  );
}
