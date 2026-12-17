'use client';

import { useEffect, useRef, useState } from 'react';
import { btnSolid, btnGhost as btnGhostToken } from '@jamiomusic/ui';
import { useLocale } from '../i18n';
import { IconDownload } from '../components/Icons';
import { useDialog } from '../use-dialog';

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

const CANVAS_WIDTH = 1080;
const CANVAS_HEIGHT = 1920;

/** Paint the 1080×1920 story card. Separate from the component so the same
 *  drawing can feed both the on-screen preview and the downloaded PNG. */
interface StoryLabels {
  subtitle: string;
  minutesLabel: string;
  playsLabel: string;
  daysLabel: string;
  topTracks: string;
  topArtists: string;
  playsCount: (count: string) => string;
}

function drawCard(
  canvas: HTMLCanvasElement,
  data: WrappedStoryProps,
  num: (value: number) => string,
  labels: StoryLabels,
  rtl: boolean,
): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  canvas.width = CANVAS_WIDTH;
  canvas.height = CANVAS_HEIGHT;
  const width = CANVAS_WIDTH;
  const height = CANVAS_HEIGHT;

  // 1. Sleek OLED background with ambient glow
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#090d14');
  bgGrad.addColorStop(0.5, '#0e1420');
  bgGrad.addColorStop(1, '#05070a');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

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

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 4;
  ctx.strokeRect(60, 60, width - 120, height - 120);

  // 2. Brand & header
  ctx.fillStyle = '#e8a33d';
  ctx.font = 'bold 38px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('JAMIO MUSIC', width / 2, 160);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 76px system-ui, -apple-system, sans-serif';
  ctx.fillText(`WRAPPED ${data.year}`, width / 2, 260);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 32px system-ui, -apple-system, sans-serif';
  ctx.fillText(labels.subtitle, width / 2, 330);

  // 3. Stats highlight box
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
  ctx.fillText(labels.minutesLabel, width / 2, boxY + 165);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
  ctx.fillText(num(data.totals.plays), width * 0.3, boxY + 260);
  ctx.fillText(num(data.totals.activeDays), width * 0.7, boxY + 260);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '500 24px system-ui, -apple-system, sans-serif';
  ctx.fillText(labels.playsLabel, width * 0.3, boxY + 305);
  ctx.fillText(labels.daysLabel, width * 0.7, boxY + 305);

  // 4. Top tracks (top 3)
  const tracksY = 820;
  ctx.fillStyle = '#e8a33d';
  ctx.font = 'bold 36px system-ui, -apple-system, sans-serif';
  ctx.textAlign = rtl ? 'right' : 'left';
  ctx.fillText(labels.topTracks, rtl ? width - 120 : 120, tracksY);

  const rowTitleX = rtl ? width - 210 : 210;
  const rowRankX = rtl ? width - 140 : 140;

  data.topTracks.slice(0, 3).forEach((track, idx) => {
    const y = tracksY + 70 + idx * 105;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.beginPath();
    ctx.roundRect(110, y - 45, width - 220, 85, 18);
    ctx.fill();

    ctx.fillStyle = '#e8a33d';
    ctx.font = 'bold 32px system-ui, -apple-system, sans-serif';
    ctx.fillText(`#${num(idx + 1)}`, rowRankX, y + 10);

    ctx.fillStyle = '#ffffff';
    ctx.font = '600 30px system-ui, -apple-system, sans-serif';
    const titleShort = track.title.length > 25 ? `${track.title.slice(0, 24)}...` : track.title;
    ctx.fillText(titleShort, rowTitleX, y);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(track.artistName, rowTitleX, y + 32);
  });

  // 5. Top artists (top 3)
  const artistsY = 1240;
  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 36px system-ui, -apple-system, sans-serif';
  ctx.fillText(labels.topArtists, rtl ? width - 120 : 120, artistsY);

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
    ctx.fillText(artist.name, rowTitleX, y + 10);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = rtl ? 'left' : 'right';
    ctx.fillText(labels.playsCount(num(artist.count)), rtl ? 140 : width - 140, y + 10);
    ctx.textAlign = rtl ? 'right' : 'left';
  });

  // 6. Footer branding
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
  ctx.font = '500 26px system-ui, -apple-system, sans-serif';
  ctx.fillText('Kanzhe Radio • Your Personal Audio Universe', width / 2, 1780);
  return true;
}

export function StoryCardModal({
  data,
  onClose,
}: {
  data: WrappedStoryProps;
  onClose: () => void;
}) {
  const { locale, t: tr, num } = useLocale();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');

  useDialog(dialogRef, true, onClose);

  // Render the preview as soon as the dialog opens (cheap: one canvas paint).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const labels: StoryLabels = {
      subtitle: tr('storySubtitle'),
      minutesLabel: tr('storyMinutesLabel'),
      playsLabel: tr('storyPlaysLabel'),
      daysLabel: tr('storyDaysLabel'),
      topTracks: tr('storyTopTracks'),
      topArtists: tr('storyTopArtists'),
      playsCount: (count) => tr('playsCount', { n: count }),
    };
    if (!drawCard(canvas, data, num, labels, locale === 'fa')) {
      setError(locale === 'fa' ? 'نمایش پیش‌نمایش کارت ممکن نشد.' : 'Could not render the card preview.');
    }
  }, [data, locale, num, tr]);

  function download() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setError('');
    setDownloading(true);
    canvas.toBlob((blob) => {
      if (!blob) {
        setDownloading(false);
        setError(locale === 'fa' ? 'ساخت تصویر ممکن نشد. دوباره تلاش کنید.' : 'Could not create the image. Please try again.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jamio-wrapped-${data.year}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Give the browser time to start the download before revoking the blob.
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDownloading(false);
    }, 'image/png');
  }

  return (
    <div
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
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="jm-story-title"
        tabIndex={-1}
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 16,
          padding: 24,
          maxWidth: 440,
          width: '100%',
          maxHeight: '92vh',
          overflowY: 'auto',
          textAlign: 'center',
          boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
        }}
      >
        <h3 id="jm-story-title" style={{ margin: '0 0 10px', fontSize: 20 }}>
          {locale === 'fa' ? `کارت استوری Wrapped ${num(data.year)}` : `Wrapped story card ${num(data.year)}`}
        </h3>
        <p style={{ color: 'var(--muted)', fontSize: 13, margin: '0 0 16px' }}>
          {locale === 'fa'
            ? 'تصویر اختصاصی با کیفیت عالی برای استوری اینستاگرام و تلگرام آماده ذخیره است.'
            : 'A high-resolution card ready to save for Instagram or Telegram stories.'}
        </p>

        <canvas
          ref={canvasRef}
          aria-label={locale === 'fa' ? 'پیش‌نمایش کارت استوری' : 'Story card preview'}
          style={{
            display: 'block',
            width: '100%',
            maxWidth: 240,
            height: 'auto',
            aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}`,
            margin: '0 auto 16px',
            borderRadius: 12,
            border: '1px solid var(--border)',
            background: 'var(--bg)',
          }}
        />
        {error && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12, marginBottom: 10 }}>{error}</p>}

        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button type="button" style={btnGhost} onClick={onClose}>
            {tr('close')}
          </button>
          <button type="button" style={btn} disabled={downloading} onClick={download}>
            {downloading ? tr('generatingCard') : (<><IconDownload size={16} /> {tr('downloadStoryCard')}</>)}
          </button>
        </div>
      </div>
    </div>
  );
}

const btn: React.CSSProperties = { ...btnSolid, padding: '9px 20px', fontSize: 14, minHeight: 44 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '9px 16px', fontSize: 14, minHeight: 44 };
