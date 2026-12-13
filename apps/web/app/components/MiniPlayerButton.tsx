'use client';

import { useEffect, useRef, useState } from 'react';
import { btnGhost as btnGhostToken } from '@jamiomusic/ui';
import { usePlayer } from '../player';

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  window?: Window | null;
}

function getPipApi(): DocumentPictureInPictureApi | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi };
  return w.documentPictureInPicture ?? null;
}

export function MiniPlayerButton({ style }: { style?: React.CSSProperties }) {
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
    if (titleEl) titleEl.textContent = current?.title || 'Kanzhe Radio';
    if (artistEl) artistEl.textContent = current?.artistName || '';
    if (coverEl) coverEl.src = current?.coverUrl || '/icon.svg';
    if (toggleBtn) toggleBtn.textContent = state.playing ? '⏸' : '▶';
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
      doc.body.style.cssText = 'margin:0;padding:12px;background:#0b0d10;color:#f2f4f8;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;gap:12px;height:100vh;box-sizing:border-box;user-select:none;';

      const img = doc.createElement('img');
      img.id = 'jm-pip-cover';
      img.src = current?.coverUrl || '/icon.svg';
      img.alt = '';
      img.style.cssText = 'width:76px;height:76px;border-radius:10px;object-fit:cover;background:#23282f;flex-shrink:0;';

      const info = doc.createElement('div');
      info.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;';

      const title = doc.createElement('div');
      title.id = 'jm-pip-title';
      title.textContent = current?.title || 'Kanzhe Radio';
      title.style.cssText = 'font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

      const artist = doc.createElement('div');
      artist.id = 'jm-pip-artist';
      artist.textContent = current?.artistName || '';
      artist.style.cssText = 'font-size:12px;color:#9aa3ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:6px;';

      const controls = doc.createElement('div');
      controls.style.cssText = 'display:flex;gap:8px;align-items:center;';

      const mkBtn = (label: string, primary = false) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.cssText = primary
          ? 'background:#1db9a3;color:#04211d;border:none;border-radius:999px;width:36px;height:36px;font-size:15px;cursor:pointer;font-weight:700;'
          : 'background:transparent;color:#f2f4f8;border:1px solid #23282f;border-radius:999px;width:32px;height:32px;font-size:13px;cursor:pointer;';
        return b;
      };

      const prevBtn = mkBtn('⏮');
      prevBtn.onclick = () => prev();
      const toggleBtn = mkBtn(state.playing ? '⏸' : '▶', true);
      toggleBtn.id = 'jm-pip-toggle';
      toggleBtn.onclick = () => toggle();
      const nextBtn = mkBtn('⏭');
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
      title="مینی‌پلیر شناور (Picture-in-Picture)"
    >
      ⧉ مینی‌پلیر
    </button>
  );
}
