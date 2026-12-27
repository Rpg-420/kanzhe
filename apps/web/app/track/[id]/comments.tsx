'use client';

/**
 * Timed comments (Phase 6) - the timeline under a track's details.
 *
 * Every row is pinned to a second of the track; the time chip drives the ONE
 * shared player (seek when this track is loaded, otherwise queue it and seek
 * once the deck actually holds it). Reads and writes are the public
 * `/tracks/:id/comments` endpoints, so this section works for a signed-out
 * visitor too - they just get an explanation instead of a composer, and a
 * failed read stays inside this card instead of taking the player down with it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDuration, localeTag } from '@kanzhe/core';
import { api } from '../../api';
import { useLocale } from '../../i18n';
import { usePlayer, usePlayerPosition, type PlayerTrack } from '../../player';
import { relativeTime } from '../../relative-time';
import { ResourceMessage } from '../../resource-state';
import { ReportButton } from '../../components/ReportButton';
import { useResource } from '../../use-resource';
import { storageGet } from '../../storage';
import { IconClose } from '../../components/Icons';

/** Mirrors the API's ceiling; the counter is enforced on the textarea too. */
const COMMENT_MAX_LENGTH = 300;
const COMMENT_LIST_LIMIT = 200;

interface TrackComment {
  id: string;
  atSeconds: number;
  body: string;
  createdAt: string;
  author: { id: string; displayName: string };
}

/**
 * The session token, kept in sync with sign-in/out on the home page.
 */
function useSessionToken(): string | null {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const read = () => { setToken(storageGet('jm_token')); };
    read();
    window.addEventListener('jm-auth-changed', read);
    return () => window.removeEventListener('jm-auth-changed', read);
  }, []);
  return token;
}

/**
 * The compose row. Its own component so the 4×/second playhead subscription
 * cannot re-render the comment list.
 */
function CommentComposer({ track, signedIn, onPosted }: {
  track: PlayerTrack;
  signedIn: boolean;
  onPosted: (comment: TrackComment) => void;
}) {
  const { t: tr, num, locale } = useLocale();
  const player = usePlayer();
  const position = usePlayerPosition();
  const [body, setBody] = useState('');
  const [atOverride, setAtOverride] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Prefilled from the shared player - but only while THIS track is the one
  // loaded, otherwise the honest anchor is the start of the track.
  const maxAt = Math.max(0, Math.floor(track.duration || 0));
  const liveAt = player.current?.id === track.id ? Math.floor(position) : 0;
  const clamp = (value: number) => (maxAt > 0 ? Math.max(0, Math.min(maxAt, value)) : Math.max(0, value));
  const at = clamp(atOverride ?? liveAt);
  const length = body.length;

  if (!signedIn) {
    return <p role="status" style={needLogin}>{tr('commentsNeedLogin')}</p>;
  }

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    const res = await api.post<{ comment: TrackComment }>(
      `/tracks/${encodeURIComponent(track.id)}/comments`,
      { atSeconds: at, body: text },
    );
    setBusy(false);
    const comment = res.data?.comment;
    if (!res.ok || !comment) {
      setError(res.error ?? tr('commentsPostFailed'));
      return;
    }
    setBody('');
    setAtOverride(null);
    onPosted(comment);
  };

  return (
    <form onSubmit={(e) => void submit(e)} style={composer}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label htmlFor="jm-comment-at" style={meta}>{tr('commentsAtLabel')}</label>
        <span style={chipStatic} dir="ltr">{formatDuration(at, locale)}</span>
        <input
          id="jm-comment-at"
          type="number"
          min={0}
          max={maxAt > 0 ? maxAt : undefined}
          step={1}
          value={at}
          onChange={(e) => {
            const next = Number(e.target.value);
            setAtOverride(clamp(Number.isFinite(next) ? Math.floor(next) : 0));
          }}
          dir="ltr"
          style={{ ...input, width: 92 }}
        />
      </div>
      <label htmlFor="jm-comment-body" style={meta}>{tr('commentsBodyLabel')}</label>
      <textarea
        id="jm-comment-body"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={COMMENT_MAX_LENGTH}
        rows={3}
        placeholder={tr('commentsPlaceholder')}
        aria-describedby="jm-comment-count"
        style={{ ...input, resize: 'vertical', minHeight: 70 }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span id="jm-comment-count" style={meta} dir="auto">
          {tr('commentsCounter', { n: num(length), max: num(COMMENT_MAX_LENGTH) })}
        </span>
        <button type="submit" style={btn} disabled={busy || body.trim().length === 0}>
          {busy ? tr('commentsSubmitting') : tr('commentsSubmit')}
        </button>
      </div>
      {error && <p role="alert" style={errorText} dir="auto">{error}</p>}
    </form>
  );
}

/** The timeline under the track card: reads, seeks, posts and deletes. */
export function TrackComments({ track }: { track: PlayerTrack }) {
  const { t: tr, dateTime, locale } = useLocale();
  const player = usePlayer();
  const token = useSessionToken();
  const signedIn = token !== null && token !== '';

  const { data, status, error, retry } = useResource<{ comments?: TrackComment[] }>(
    `/tracks/${encodeURIComponent(track.id)}/comments?limit=${COMMENT_LIST_LIMIT}`,
  );

  // The viewer's own permissions come from the non-admin endpoint; normal
  // listeners must never trigger an admin ACL read just by opening comments.
  const me = useResource<{ user?: { id: string } }>(signedIn ? '/auth/me' : null);
  const permissions = useResource<{
    permissions?: Record<string, { read?: boolean; write?: boolean }>;
  }>(signedIn ? '/me/permissions' : null);
  const viewerId = me.data?.user?.id ?? null;
  const moderator = permissions.data?.permissions?.tracks?.write === true;

  const [added, setAdded] = useState<TrackComment[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [deleting, setDeleting] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [undoComment, setUndoComment] = useState<TrackComment | null>(null);

  const comments = useMemo(() => {
    const seen = new Set<string>();
    const merged: TrackComment[] = [];
    for (const comment of [...(data?.comments ?? []), ...added]) {
      if (seen.has(comment.id) || removed.includes(comment.id)) continue;
      seen.add(comment.id);
      merged.push(comment);
    }
    return merged.sort((a, b) => a.atSeconds - b.atSeconds || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }, [data, added, removed]);

  /**
   * A pending jump to a track the player had to load first. The provider
   * assigns the deck's source in its own effect, so the seek is retried for a
   * couple of seconds instead of guessing a delay - and it stops as soon as the
   * playhead actually reports the target.
   */
  const pendingSeekRef = useRef<number | null>(null);
  const seekRef = useRef(player.seek);
  seekRef.current = player.seek;
  const getPositionRef = useRef(player.getPosition);
  getPositionRef.current = player.getPosition;
  const currentId = player.current?.id ?? null;

  useEffect(() => {
    if (pendingSeekRef.current === null || currentId !== track.id) return;
    const target = pendingSeekRef.current;
    const attempt = (): boolean => {
      if (Math.abs(getPositionRef.current() - target) < 2) return true;
      seekRef.current(target);
      return false;
    };
    const tick = window.setInterval(() => {
      if (!attempt()) return;
      pendingSeekRef.current = null;
      window.clearInterval(tick);
    }, 200);
    const stop = window.setTimeout(() => {
      pendingSeekRef.current = null;
      window.clearInterval(tick);
    }, 5000);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(stop);
    };
  }, [currentId, track.id]);

  const jumpTo = (seconds: number) => {
    const target = Math.max(0, Math.floor(seconds));
    // The chip only ever drives the ONE player: seek when this track is the one
    // loaded, otherwise make it the current track and jump once it is.
    if (currentId === track.id) {
      player.seek(target);
      return;
    }
    pendingSeekRef.current = target;
    player.playTrack(track);
  };

  const remove = async (comment: TrackComment) => {
    if (!window.confirm(tr('commentsDeleteConfirm'))) return;
    setDeleting(comment.id);
    setActionError(null);
    const res = await api.del(`/tracks/${encodeURIComponent(track.id)}/comments/${encodeURIComponent(comment.id)}`);
    setDeleting('');
    if (!res.ok) {
      setActionError(res.error ?? tr('commentsDeleteFailed'));
      return;
    }
    setRemoved((prev) => [...prev, comment.id]);
    // Undo recreates through POST, so it may only offer itself for the
    // viewer's own comment; reposting a moderated comment would change author.
    setUndoComment(comment.author.id === viewerId ? comment : null);
    retry();
  };

  /** Recreate a just-deleted comment: the server assigns a fresh id. */
  const undoRemove = async () => {
    if (!undoComment) return;
    const res = await api.post<{ comment: TrackComment }>(
      `/tracks/${encodeURIComponent(track.id)}/comments`,
      { atSeconds: undoComment.atSeconds, body: undoComment.body },
    );
    if (!res.ok || !res.data?.comment) {
      setActionError(res.error ?? tr('commentsPostFailed'));
      return;
    }
    setRemoved((prev) => prev.filter((id) => id !== undoComment.id));
    setAdded((prev) => [...prev, res.data!.comment]);
    setUndoComment(null);
    retry();
  };

  const canDelete = (comment: TrackComment) =>
    signedIn && (comment.author.id === viewerId || moderator);

  const now = Date.now();
  const tag = localeTag(locale);
  const firstLoad = status === 'loading' && data === null;

  return (
    <section style={card} aria-labelledby="jm-comments-title">
      <h2 id="jm-comments-title" style={{ margin: '0 0 4px', fontSize: 19 }}>{tr('commentsTitle')}</h2>
      <p style={{ ...meta, marginTop: 0 }}>{tr('commentsDesc')}</p>
      {undoComment && (
        <p style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--accent)', fontSize: 13 }}>
          <span>{tr('undoDeletePrompt')}</span>
          <button type="button" onClick={() => void undoRemove()} style={chip}>{tr('undo')}</button>
          <button type="button" onClick={() => setUndoComment(null)} style={chip} aria-label={tr('close')}><IconClose size={12} /></button>
        </p>
      )}

      {firstLoad && <p style={meta}>{tr('loading')}</p>}
      <ResourceMessage status={status} error={error} retry={retry} />

      {status === 'ok' && comments.length === 0 && <p style={meta}>{tr('commentsEmpty')}</p>}

      {comments.length > 0 && (
        <ul style={list}>
          {comments.map((comment) => {
            const when = relativeTime(comment.createdAt, tag, now);
            const time = formatDuration(comment.atSeconds, locale);
            return (
              <li key={comment.id} style={item}>
                <button
                  type="button"
                  style={chip}
                  dir="ltr"
                  onClick={() => jumpTo(comment.atSeconds)}
                  aria-label={tr('commentsSeek', { time })}
                  title={tr('commentsSeek', { time })}
                >
                  {time}
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={bodyText} dir="auto">{comment.body}</p>
                  <p style={meta}>
                    <b>{comment.author.displayName}</b>
                    {when ? <>{' · '}<span title={dateTime(comment.createdAt)}>{when}</span></> : null}
                  </p>
                </div>
                <span style={{ display: 'flex', alignItems: 'flex-start', gap: 6, flex: 'none' }}>
                  <ReportButton targetType="comment" targetId={comment.id} />
                  {canDelete(comment) && (
                    <button
                      type="button"
                      style={deleteBtn}
                      aria-label={tr('commentsDelete')}
                      title={tr('commentsDelete')}
                      disabled={deleting === comment.id}
                      onClick={() => void remove(comment)}
                    >
                      <IconClose size={14} />
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {actionError && <p role="alert" style={errorText} dir="auto">{actionError}</p>}

      <CommentComposer
        track={track}
        signedIn={signedIn}
        onPosted={(comment) => {
          setAdded((prev) => [...prev, comment]);
          setRemoved((prev) => prev.filter((id) => id !== comment.id));
          retry();
        }}
      />
    </section>
  );
}

const card: React.CSSProperties = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 14,
  padding: 20,
  marginTop: 16,
  display: 'grid',
  gap: 8,
};
const meta: React.CSSProperties = { color: 'var(--muted)', fontSize: 12, margin: 0 };
const list: React.CSSProperties = { listStyle: 'none', padding: 0, margin: '6px 0', display: 'grid', gap: 2 };
const item: React.CSSProperties = {
  display: 'flex',
  gap: 12,
  alignItems: 'flex-start',
  padding: '10px 0',
  borderBottom: '1px solid var(--border)',
};
const chip: React.CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  background: 'var(--bg)',
  color: 'var(--accent)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '3px 8px',
  cursor: 'pointer',
  fontSize: 13,
  flex: 'none',
  minHeight: 44,
  minWidth: 44,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};
const chipStatic: React.CSSProperties = {
  ...chip,
  cursor: 'default',
  padding: '2px 6px',
};
const bodyText: React.CSSProperties = { margin: '0 0 4px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const deleteBtn: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--muted)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '2px 8px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  flex: 'none',
  minHeight: 44,
  minWidth: 44,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};
const composer: React.CSSProperties = {
  display: 'grid',
  gap: 6,
  marginTop: 12,
  paddingTop: 12,
  borderTop: '1px solid var(--border)',
};
const input: React.CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  borderRadius: 8,
  padding: '8px 12px',
  fontFamily: 'inherit',
  width: '100%',
};
const btn: React.CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  border: 'none',
  borderRadius: 8,
  padding: '8px 16px',
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
};
const needLogin: React.CSSProperties = {
  margin: '12px 0 0',
  padding: '10px 14px',
  border: '1px solid var(--border)',
  borderRadius: 10,
  background: 'var(--bg)',
  color: 'var(--fg)',
  fontSize: 13,
};
const errorText: React.CSSProperties = { margin: 0, color: 'var(--danger-fg)', fontSize: 12 };
