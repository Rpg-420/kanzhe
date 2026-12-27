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
import { formatDuration } from '@kanzhe/core';
import { useResource } from '../../use-resource';
import { useLocale } from '../../i18n';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  EmptyState,
  btn,
  btnGhost,
  formGrid,
  input,
  muted,
  srOnly,
  table,
  td,
  th,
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

function shortId(id: string | null): string {
  if (!id) return '-';
  return id.length > 10 ? `${id.slice(0, 10)}…` : id;
}

const EPISODE_PAGE_SIZE = 25;

export default function PodcastsPage() {
  const { t: tr, num, date, locale } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const allowed = canRead('ingest');
  const writable = canWrite('ingest');
  const res = useResource<PodcastsPayload>(allowed ? '/admin/podcasts' : null);
  const shows = res.data?.shows ?? [];
  const episodes = res.data?.episodes ?? [];
  const [showId, setShowId] = useState('');
  const [episodePage, setEpisodePage] = useState(0);
  const [refetchBusy, setRefetchBusy] = useState('');
  const canRefetch = (s: Show) => s.source === 'RSS' && /^https?:\/\//i.test(s.externalId ?? '');
  const episodeLabel = tr('podEpisode');
  const showTitle = (id: string) => shows.find((s) => s.id === id)?.title ?? shortId(id);
  const episodePageCount = Math.max(1, Math.ceil(episodes.length / EPISODE_PAGE_SIZE));
  const currentEpisodePage = Math.min(episodePage, episodePageCount - 1);
  const visibleEpisodes = episodes.slice(
    currentEpisodePage * EPISODE_PAGE_SIZE,
    (currentEpisodePage + 1) * EPISODE_PAGE_SIZE,
  );

  async function addShow(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const body = textBody(new FormData(form), ['title', 'description', 'coverUrl', 'source', 'externalId']);
    setBusy('show');
    setMsg('');
    const out = await adminRequest<{ show?: Show }>('/admin/podcasts', { method: 'POST', body });
    setBusy('');
    setMsg(out.ok ? tr('msgFormOk', { label: tr('adminNavPodcasts') }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      form.reset();
      res.retry();
    }
  }

  async function importRss(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const feedUrl = fdValue(new FormData(form), 'feedUrl');
    if (!/^https?:\/\/[^\s]+$/i.test(feedUrl)) {
      setMsg(tr('podFeedUrlInvalid'), 'error');
      return;
    }
    setBusy('rss');
    setMsg('');
    const out = await adminRequest<{ show?: Show; importedEpisodes?: number }>('/admin/podcasts/import-rss', {
      method: 'POST',
      body: { feedUrl },
    });
    setBusy('');
    if (out.ok) {
      setMsg(tr('importRssSuccess', { n: num(out.data?.importedEpisodes ?? 0) }));
      form.reset();
      setEpisodePage(0);
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function refetchShow(show: Show) {
    if (refetchBusy) return;
    setRefetchBusy(show.id);
    setMsg('');
    const out = await adminRequest<{ importedEpisodes?: number; totalEpisodes?: number }>(
      `/admin/podcasts/${encodeURIComponent(show.id)}/refetch`,
      { method: 'POST' },
    );
    setRefetchBusy('');
    if (out.ok) {
      setMsg(tr('podRefetchDone', { n: num(out.data?.importedEpisodes ?? 0) }), 'ok');
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function addEpisode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const chosenShow = fdValue(fd, 'showId');
    if (!chosenShow) {
      setMsg(tr('podChooseShow'), 'error');
      return;
    }
    const body: Record<string, unknown> = textBody(fd, ['title', 'description', 'coverUrl', 'streamUrl', 'trackId', 'externalId']);
    const published = fdValue(fd, 'publishedAt');
    if (published) {
      const ms = Date.parse(published);
      if (!Number.isNaN(ms)) body.publishedAt = new Date(ms).toISOString();
    }
    const duration = fdValue(fd, 'duration');
    if (duration) {
      const seconds = Number(duration);
      if (Number.isInteger(seconds) && seconds >= 0) body.duration = seconds;
    }

    setBusy('episode');
    setMsg('');
    const out = await adminRequest<{ episode?: Episode }>(`/admin/podcasts/${encodeURIComponent(chosenShow)}/episodes`, {
      method: 'POST',
      body,
    });
    setBusy('');
    setMsg(out.ok ? tr('msgFormOk', { label: episodeLabel }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      form.reset();
      setShowId('');
      setEpisodePage(0);
      res.retry();
    }
  }

  async function attach(episodeId: string, e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const trackId = fdValue(new FormData(form), 'trackId');
    if (!trackId) {
      setMsg(tr('podTrackIdRequired'), 'error');
      return;
    }
    setBusy(episodeId);
    setMsg('');
    const out = await adminRequest<{ episode?: Episode }>(`/admin/podcasts/episodes/${encodeURIComponent(episodeId)}/attach`, {
      method: 'PATCH',
      body: { trackId },
    });
    setBusy('');
    setMsg(out.ok ? tr('msgStreamAttached') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      form.reset();
      res.retry();
    }
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      <AdminSection title={tr('adminNavPodcasts')} actions={<span style={muted}>{num(shows.length)}</span>}>
        {res.data !== null && shows.length === 0 && <EmptyState title={tr('noResults')} />}
        {shows.length > 0 && (
          <div className="adm-table-wrap">
<table style={table}>
            <caption style={srOnly}>{tr('adminNavPodcasts')}</caption>
            <thead>
              <tr>
                <th scope="col" style={th}>{tr('colTitle')}</th>
                <th scope="col" style={th}>{tr('colSource')}</th>
                <th scope="col" style={th}>{tr('adminExternalId')}</th>
                <th scope="col" style={th}>{tr('colItems')}</th>
                <th scope="col" style={th}>{tr('adminColCreated')}</th>
                {writable && <th scope="col" style={th}>{tr('colActions')}</th>}
              </tr>
            </thead>
            <tbody>
              {shows.map((s) => (
                <tr key={s.id}>
                  <td style={td}>{s.title}</td>
                  <td style={td}><code dir="ltr">{s.source}</code></td>
                  <td style={td}><span dir="ltr">{shortId(s.externalId)}</span></td>
                  <td style={td}>{num(s.episodeCount)}</td>
                  <td style={td}>{date(s.createdAt)}</td>
                  {writable && (
                    <td style={td}>
                      {canRefetch(s) ? (
                        <button
                          type="button"
                          style={btnGhost}
                          disabled={refetchBusy !== ''}
                          onClick={() => void refetchShow(s)}
                        >
                          {refetchBusy === s.id ? '…' : tr('podRefetchAction')}
                        </button>
                      ) : (
                        <span style={muted}>{tr('dash')}</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </AdminSection>

      {writable && (
        <AdminSection title={tr('importRss')}>
          <form onSubmit={(e) => void importRss(e)} style={formGrid}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                name="feedUrl"
                aria-label={tr('feedUrl')}
                placeholder={tr('feedUrl')}
                dir="ltr"
                style={{ ...input, flex: 1, minWidth: 260 }}
                required
              />
              <button type="submit" style={btn} disabled={busy !== ''}>
                {busy === 'rss' ? '…' : tr('importRssAction')}
              </button>
            </div>
          </form>
        </AdminSection>
      )}

      {writable && (
        <AdminSection title={`${tr('add')} ${tr('adminNavPodcasts')}`}>
          <form onSubmit={(e) => void addShow(e)} style={formGrid}>
            <div className="jm-cols-2">
              <input name="title" aria-label={tr('fieldTitle')} placeholder={tr('fieldTitle')} required style={input} />
              <input name="source" aria-label={tr('colSource')} placeholder={`${tr('colSource')} (ITUNES)`} style={input} />
            </div>
            <input name="description" aria-label={tr('playlistDescField')} placeholder={tr('playlistDescField')} style={input} />
            <div className="jm-cols-2">
              <input name="coverUrl" aria-label={tr('fieldCover')} placeholder={tr('fieldCover')} dir="ltr" style={input} />
              <input name="externalId" aria-label={tr('adminExternalId')} placeholder={tr('adminExternalId')} dir="ltr" style={input} />
            </div>
            <button type="submit" style={btn} disabled={busy !== ''}>{tr('add')}</button>
          </form>
        </AdminSection>
      )}

      {writable && (
        <AdminSection title={`${tr('add')} ${episodeLabel}`}>
          <form onSubmit={(e) => void addEpisode(e)} style={formGrid}>
            <select
              name="showId"
              aria-label={tr('adminNavPodcasts')}
              value={showId}
              onChange={(e) => setShowId(e.target.value)}
              style={input}
              required
            >
              <option value="">{`${tr('dash')} ${tr('adminNavPodcasts')}`}</option>
              {shows.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select>
            <input name="title" aria-label={tr('fieldTitle')} placeholder={tr('fieldTitle')} required style={input} />
            <input name="description" aria-label={tr('playlistDescField')} placeholder={tr('playlistDescField')} style={input} />
            <div className="jm-cols-2">
              <input name="publishedAt" aria-label={tr('colTime')} placeholder={tr('colTime')} type="datetime-local" style={input} />
              <input name="duration" aria-label={tr('adminDuration')} placeholder={tr('adminDuration')} type="number" min={0} step={1} dir="ltr" style={input} />
            </div>
            <div className="jm-cols-2">
              <input name="coverUrl" aria-label={tr('fieldCover')} placeholder={tr('fieldCover')} dir="ltr" style={input} />
              <input name="streamUrl" aria-label={tr('fieldStreamUrl')} placeholder={tr('fieldStreamUrl')} dir="ltr" style={input} />
            </div>
            <div className="jm-cols-2">
              <input name="trackId" aria-label={tr('adminTrackId')} placeholder={tr('adminTrackId')} dir="ltr" style={input} />
              <input name="externalId" aria-label={tr('adminExternalId')} placeholder={tr('adminExternalId')} dir="ltr" style={input} />
            </div>
            <button type="submit" style={btn} disabled={busy !== ''}>{tr('add')}</button>
          </form>
        </AdminSection>
      )}

      <AdminSection title={episodeLabel} actions={<span style={muted}>{num(episodes.length)}</span>}>
        {res.data !== null && episodes.length === 0 && <EmptyState title={tr('noResults')} />}
        {episodes.length > 0 && (
          <div className="adm-table-wrap">
<table style={table}>
            <caption style={srOnly}>{episodeLabel}</caption>
            <thead>
              <tr>
                <th scope="col" style={th}>{tr('adminNavPodcasts')}</th>
                <th scope="col" style={th}>{episodeLabel}</th>
                <th scope="col" style={th}>{tr('colTime')}</th>
                <th scope="col" style={th}>{tr('adminDuration')}</th>
                <th scope="col" style={th}>{tr('tracks')}</th>
                <th scope="col" style={th}>{tr('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleEpisodes.map((ep) => (
                <tr key={ep.id}>
                  <td style={td}>{showTitle(ep.showId)}</td>
                  <td style={td}>{ep.title}</td>
                  <td style={td}>{ep.publishedAt ? date(ep.publishedAt) : tr('dash')}</td>
                  <td style={td}><span dir="ltr">{ep.duration === null ? tr('dash') : formatDuration(ep.duration, locale)}</span></td>
                  <td style={td}><span dir="ltr">{shortId(ep.trackId)}</span></td>
                  <td style={td}>
                    {writable ? (
                      <form onSubmit={(e) => void attach(ep.id, e)} style={{ ...formGrid, gap: 4 }}>
                        <input name="trackId" aria-label={`${tr('adminTrackId')}: ${ep.title}`} placeholder={tr('adminTrackId')} dir="ltr" style={{ ...input, fontSize: 12 }} />
                        <button type="submit" style={btnGhost} disabled={busy !== ''}>{tr('save')}</button>
                      </form>
                    ) : (
                      <span style={muted}>{tr('dash')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
        {episodePageCount > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <button type="button" style={btnGhost} disabled={currentEpisodePage === 0} onClick={() => setEpisodePage(currentEpisodePage - 1)}>
              {tr('previous')}
            </button>
            <span style={muted}>{`${num(currentEpisodePage + 1)} / ${num(episodePageCount)}`}</span>
            <button type="button" style={btnGhost} disabled={currentEpisodePage >= episodePageCount - 1} onClick={() => setEpisodePage(currentEpisodePage + 1)}>
              {tr('next')}
            </button>
          </div>
        )}
      </AdminSection>
    </AdminGate>
  );
}
