'use client';

/**
 * /admin/podcasts — the podcast show/episode catalogue (ingest).
 *
 * Reads the one guarded management endpoint `/admin/podcasts`; all three
 * mutations go through `adminRequest` so the server's `{ error }` text (Farsi)
 * reaches the status line. Nothing here invents a stream: attaching a track
 * sends only an id, and the API refuses any id that is not a real Track.
 */
import { useState, type FormEvent } from 'react';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  btn,
  btnGhost,
  formGrid,
  input,
  muted,
  table,
  td,
  th,
  twoCols,
} from '../admin-ui';

interface Show {
  id: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  source: string;
  externalId: string | null;
  createdAt: string;
  episodeCount: number;
}

interface Episode {
  id: string;
  showId: string;
  title: string;
  description: string | null;
  publishedAt: string | null;
  duration: number | null;
  coverUrl: string | null;
  streamUrl: string | null;
  trackId: string | null;
  externalId: string | null;
  createdAt: string;
}

interface PodcastsPayload {
  shows?: Show[];
  episodes?: Episode[];
}

function fdValue(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** Collect only non-blank text fields; the server treats blanks as "absent". */
function textBody(fd: FormData, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = fdValue(fd, key);
    if (value) out[key] = value;
  }
  return out;
}

function fmtDuration(seconds: number | null): string {
  if (seconds === null) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function shortId(id: string | null): string {
  if (!id) return '—';
  return id.length > 10 ? `${id.slice(0, 10)}…` : id;
}

export default function PodcastsPage() {
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const allowed = canRead('ingest');
  const writable = canWrite('ingest');
  const res = useResource<PodcastsPayload>(allowed ? '/admin/podcasts' : null);
  const shows = res.data?.shows ?? [];
  const episodes = res.data?.episodes ?? [];
  const [showId, setShowId] = useState('');
  const showTitle = (id: string) => shows.find((s) => s.id === id)?.title ?? shortId(id);

  async function addShow(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = textBody(new FormData(e.currentTarget), ['title', 'description', 'coverUrl', 'source', 'externalId']);
    setBusy('show');
    setMsg('');
    const out = await adminRequest<{ show?: Show }>('/admin/podcasts', { method: 'POST', body });
    setBusy('');
    setMsg(out.ok ? 'پادکست اضافه شد.' : (out.error ?? 'خطا در افزودن پادکست.'));
    if (out.ok) {
      e.currentTarget.reset();
      res.retry();
    }
  }

  async function addEpisode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const chosenShow = fdValue(fd, 'showId') || showId || shows[0]?.id;
    if (!chosenShow) {
      setMsg('ابتدا یک پادکست بسازید.');
      return;
    }
    const body: Record<string, unknown> = textBody(fd, ['title', 'description', 'coverUrl', 'streamUrl', 'trackId', 'externalId']);
    const published = fdValue(fd, 'publishedAt');
    if (published && !Number.isNaN(Date.parse(published))) body.publishedAt = published;
    const duration = fdValue(fd, 'duration');
    if (duration && Number.isFinite(Number(duration))) body.duration = Number(duration);

    setBusy('episode');
    setMsg('');
    const out = await adminRequest<{ episode?: Episode }>(`/admin/podcasts/${encodeURIComponent(chosenShow)}/episodes`, {
      method: 'POST',
      body,
    });
    setBusy('');
    setMsg(out.ok ? 'قسمت اضافه شد.' : (out.error ?? 'خطا در افزودن قسمت.'));
    if (out.ok) {
      e.currentTarget.reset();
      res.retry();
    }
  }

  async function attach(episodeId: string, e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trackId = fdValue(new FormData(e.currentTarget), 'trackId');
    if (!trackId) {
      setMsg('شناسه آهنگ الزامی است.');
      return;
    }
    setBusy(episodeId);
    setMsg('');
    const out = await adminRequest<{ episode?: Episode }>(`/admin/podcasts/episodes/${encodeURIComponent(episodeId)}/attach`, {
      method: 'PATCH',
      body: { trackId },
    });
    setBusy('');
    setMsg(out.ok ? 'آهنگ به قسمت متصل شد.' : (out.error ?? 'خطا در اتصال آهنگ.'));
    if (out.ok) {
      e.currentTarget.reset();
      res.retry();
    }
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      <AdminSection title="پادکستها" actions={<span style={muted}>{shows.length} پادکست</span>}>
        {res.data !== null && shows.length === 0 && <p style={muted}>هیچ پادکستی ثبت نشده است.</p>}
        {shows.length > 0 && (
          <table style={table}>
            <thead>
              <tr>
                <th scope="col" style={th}>عنوان</th>
                <th scope="col" style={th}>منبع</th>
                <th scope="col" style={th}>شناسه خارجی</th>
                <th scope="col" style={th}>تعداد قسمتها</th>
                <th scope="col" style={th}>ایجاد</th>
              </tr>
            </thead>
            <tbody>
              {shows.map((s) => (
                <tr key={s.id}>
                  <td style={td}>{s.title}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{s.source}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{shortId(s.externalId)}</td>
                  <td style={td}>{s.episodeCount}</td>
                  <td style={td}>{new Date(s.createdAt).toLocaleDateString('fa-IR')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AdminSection>

      {writable && (
        <AdminSection title="افزودن پادکست">
          <form onSubmit={(e) => void addShow(e)} style={formGrid}>
            <div style={twoCols}>
              <input name="title" aria-label="عنوان پادکست" placeholder="عنوان پادکست" required style={input} />
              <input name="source" aria-label="منبع (پیشفرض ITUNES)" placeholder="منبع (پیشفرض ITUNES)" style={input} />
            </div>
            <input name="description" aria-label="توضیح" placeholder="توضیح" style={input} />
            <div style={twoCols}>
              <input name="coverUrl" aria-label="آدرس تصویر" placeholder="آدرس تصویر" style={input} />
              <input name="externalId" aria-label="شناسه خارجی" placeholder="شناسه خارجی" style={input} />
            </div>
            <button type="submit" style={btn} disabled={busy === 'show'}>افزودن پادکست</button>
          </form>
        </AdminSection>
      )}

      {writable && (
        <AdminSection title="افزودن قسمت">
          <form onSubmit={(e) => void addEpisode(e)} style={formGrid}>
            <select
              name="showId"
              aria-label="پادکست"
              value={showId}
              onChange={(e) => setShowId(e.target.value)}
              style={input}
            >
              <option value="">— انتخاب پادکست —</option>
              {shows.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select>
            <input name="title" aria-label="عنوان قسمت" placeholder="عنوان قسمت" required style={input} />
            <input name="description" aria-label="توضیح قسمت" placeholder="توضیح قسمت" style={input} />
            <div style={twoCols}>
              <input name="publishedAt" aria-label="تاریخ انتشار" placeholder="تاریخ انتشار" type="datetime-local" style={input} />
              <input name="duration" aria-label="مدت (ثانیه)" placeholder="مدت (ثانیه)" type="number" min={0} style={input} />
            </div>
            <div style={twoCols}>
              <input name="coverUrl" aria-label="آدرس تصویر قسمت" placeholder="آدرس تصویر قسمت" style={input} />
              <input name="streamUrl" aria-label="آدرس پخش" placeholder="آدرس پخش" style={input} />
            </div>
            <div style={twoCols}>
              <input name="trackId" aria-label="شناسه آهنگ (اختیاری)" placeholder="شناسه آهنگ (اختیاری)" style={input} />
              <input name="externalId" aria-label="شناسه خارجی قسمت" placeholder="شناسه خارجی قسمت" style={input} />
            </div>
            <button type="submit" style={btn} disabled={busy === 'episode'}>افزودن قسمت</button>
          </form>
        </AdminSection>
      )}

      <AdminSection title="قسمتها" actions={<span style={muted}>{episodes.length} قسمت</span>}>
        {res.data !== null && episodes.length === 0 && <p style={muted}>هیچ قسمتی ثبت نشده است.</p>}
        {episodes.length > 0 && (
          <table style={table}>
            <thead>
              <tr>
                <th scope="col" style={th}>پادکست</th>
                <th scope="col" style={th}>قسمت</th>
                <th scope="col" style={th}>انتشار</th>
                <th scope="col" style={th}>مدت</th>
                <th scope="col" style={th}>آهنگ متصل</th>
                <th scope="col" style={th}>اتصال آهنگ</th>
              </tr>
            </thead>
            <tbody>
              {episodes.map((ep) => (
                <tr key={ep.id}>
                  <td style={td}>{showTitle(ep.showId)}</td>
                  <td style={td}>{ep.title}</td>
                  <td style={td}>{ep.publishedAt ? new Date(ep.publishedAt).toLocaleDateString('fa-IR') : '—'}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{fmtDuration(ep.duration)}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{shortId(ep.trackId)}</td>
                  <td style={td}>
                    {writable ? (
                      <form onSubmit={(e) => void attach(ep.id, e)} style={{ ...formGrid, gap: 4 }}>
                        <input name="trackId" aria-label={`شناسه آهنگ برای ${ep.title}`} placeholder="شناسه آهنگ" style={{ ...input, fontSize: 12 }} />
                        <button type="submit" style={btnGhost} disabled={busy === ep.id}>اتصال</button>
                      </form>
                    ) : (
                      <span style={muted}>—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AdminSection>
    </AdminGate>
  );
}
