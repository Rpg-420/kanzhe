'use client';

import { useRef, useState } from 'react';
import { btnSolid, btnGhost as btnGhostToken } from '@jamiomusic/ui';
import { useLocale } from '../i18n';
import { IconDownload } from '../components/Icons';

interface WrappedTotals {
  plays: number;
  minutes: number;
  distinctTracks: number;
  distinctArtists: number;
  activeDays: number;
}

interface WrappedStoryProps {
  year: number;
  totals: WrappedTotals;
  topTracks: Array<{ title: string; artistName: string; plays: number }>;
  topArtists: Array<{ name: string; count: number }>;
}

export function StoryCardModal({
  data,
  onClose,
}: {
  data: WrappedStoryProps;
  onClose: () => void;
}) {
  const { t: tr, num } = useLocale();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [downloading, setDownloading] = useState(false);

  function renderAndDownload() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setDownloading(true);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = 1080;
    const height = 1920;
    canvas.width = width;
    canvas.height = height;

    // 1. Sleek OLED Background with ambient glow
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#090d14');
    bgGrad.addColorStop(0.5, '#0e1420');
    bgGrad.addColorStop(1, '#05070a');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Ambient glow spheres
    const glow1 = ctx.createRadialGradient(width * 0.8, height * 0.2, 10, width * 0.8, height * 0.2, 500);
    glow1.addColorStop(0, 'rgba(232, 163, 61, 0.28)');
    glow1.addColorStop(1, 'rgba(232, 163, 61, 0)');
    ctx.fillStyle = glow1;
    ctx.fillRect(0, 0, width, height);

    const glow2 = ctx.createRadialGradient(width * 0.2, height * 0.75, 10, width * 0.2, height * 0.75, 550);
    glow2.addColorStop(0, 'rgba(56, 189, 248, 0.2)');
    glow2.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, width, height);

    // Decorative grid border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 4;
    ctx.strokeRect(60, 60, width - 120, height - 120);

    // 2. Brand & Header
    ctx.fillStyle = '#e8a33d';
    ctx.font = 'bold 38px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('JAMIO MUSIC', width / 2, 160);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 76px system-ui, -apple-system, sans-serif';
    ctx.fillText(`WRAPPED ${data.year}`, width / 2, 260);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 32px system-ui, -apple-system, sans-serif';
    ctx.fillText('یک سال خاطره‌سازی با موسیقی', width / 2, 330);

    // 3. Stats Highlight Box
    const boxY = 410;
    const boxH = 340;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.beginPath();
    ctx.roundRect(110, boxY, width - 220, boxH, 28);
    ctx.fill();
    ctx.strokeStyle = 'rgba(232, 163, 61, 0.25)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#e8a33d';
    ctx.font = 'bold 74px system-ui, -apple-system, sans-serif';
    ctx.fillText(num(data.totals.minutes), width / 2, boxY + 110);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 30px system-ui, -apple-system, sans-serif';
    ctx.fillText('دقیقه هم‌نوازی و گوش‌سپاری', width / 2, boxY + 165);

    // Sub metrics row
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${num(data.totals.plays)}`, width * 0.3, boxY + 260);
    ctx.fillText(`${num(data.totals.activeDays)}`, width * 0.7, boxY + 260);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 24px system-ui, -apple-system, sans-serif';
    ctx.fillText('بار پخش', width * 0.3, boxY + 305);
    ctx.fillText('روز همراهی', width * 0.7, boxY + 305);

    // 4. Top Tracks (Top 3)
    const tracksY = 820;
    ctx.fillStyle = '#e8a33d';
    ctx.font = 'bold 36px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('🎵 برترین قطعات من', width - 120, tracksY);

    ctx.textAlign = 'right';
    data.topTracks.slice(0, 3).forEach((track, idx) => {
      const y = tracksY + 70 + idx * 105;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.beginPath();
      ctx.roundRect(110, y - 45, width - 220, 85, 18);
      ctx.fill();

      ctx.fillStyle = '#e8a33d';
      ctx.font = 'bold 32px system-ui, -apple-system, sans-serif';
      ctx.fillText(`#${num(idx + 1)}`, width - 140, y + 10);

      ctx.fillStyle = '#ffffff';
      ctx.font = '600 30px system-ui, -apple-system, sans-serif';
      const titleShort = track.title.length > 25 ? `${track.title.slice(0, 24)}...` : track.title;
      ctx.fillText(titleShort, width - 210, y);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '400 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(track.artistName, width - 210, y + 32);
    });

    // 5. Top Artists (Top 3)
    const artistsY = 1240;
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 36px system-ui, -apple-system, sans-serif';
    ctx.fillText('👑 هنرمندان محبوب من', width - 120, artistsY);

    data.topArtists.slice(0, 3).forEach((artist, idx) => {
      const y = artistsY + 70 + idx * 105;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.beginPath();
      ctx.roundRect(110, y - 45, width - 220, 85, 18);
      ctx.fill();

      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 32px system-ui, -apple-system, sans-serif';
      ctx.fillText(`#${num(idx + 1)}`, width - 140, y + 10);

      ctx.fillStyle = '#ffffff';
      ctx.font = '600 32px system-ui, -apple-system, sans-serif';
      ctx.fillText(artist.name, width - 210, y + 10);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 24px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`${num(artist.count)} پخش`, 140, y + 10);
      ctx.textAlign = 'right';
    });

    // 6. Footer branding
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '500 26px system-ui, -apple-system, sans-serif';
    ctx.fillText('Kanzhe Radio • Your Personal Audio Universe', width / 2, 1780);

    // Export image blob
    canvas.toBlob((blob) => {
      if (!blob) {
        setDownloading(false);
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jamio-wrapped-${data.year}.png`;
      a.click();
      URL.revokeObjectURL(url);
      setDownloading(false);
    }, 'image/png');
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        background: 'rgba(0, 0, 0, 0.85)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 16,
          padding: 24,
          maxWidth: 440,
          width: '100%',
          textAlign: 'center',
          boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
        }}
      >
        <h3 style={{ margin: '0 0 10px', fontSize: 20 }}>کارت استوری Wrapped {data.year}</h3>
        <p style={{ color: 'var(--muted)', fontSize: 13, margin: '0 0 20px' }}>
          تصویر اختصاصی با کیفیت عالی برای استوری اینستاگرام و تلگرام آماده ذخیره است.
        </p>

        <canvas ref={canvasRef} style={{ display: 'none' }} />

        <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
          <button
            type="button"
            style={btnGhost}
            onClick={onClose}
          >
            بستن
          </button>
          <button
            type="button"
            style={btn}
            disabled={downloading}
            onClick={renderAndDownload}
          >
            {downloading ? tr('generatingCard') : (<><IconDownload size={16} /> {tr('downloadStoryCard')}</>)}
          </button>
        </div>
      </div>
    </div>
  );
}

const btn: React.CSSProperties = { ...btnSolid, padding: '9px 20px', fontSize: 14 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '9px 16px', fontSize: 14 };
