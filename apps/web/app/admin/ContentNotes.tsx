'use client';

/**
 * ContentNotes - internal, admin-only annotations pinned to a track or artist.
 * Collapsed by default (no request until opened) so 20 track editors do not
 * fire 20 requests when the tracks page loads. Reading follows tracks:read and
 * writing follows tracks:write; the API enforces both.
 */
import { useEffect, useState } from 'react';
import { useConfirm } from '../components/confirm-dialog';
import { useLocale } from '../i18n';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { useAdmin } from './admin-context';
import { adminRequest } from './admin-fetch';
import { AdminLoading, btn, input, muted } from './admin-ui';

interface NoteRow {
  id: string;
  targetType: 'track' | 'artist';
  targetId: string;
  body: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

export default function ContentNotes({
  targetType,
  targetId,
  defaultOpen = false,
}: {
  targetType: 'track' | 'artist';
  targetId: string;
  defaultOpen?: boolean;
}) {
  const { t: tr, num, dateTime } = useLocale();
  const { canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const canNote = canWrite('tracks');
  const [open, setOpen] = useState(defaultOpen);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  useEffect(() => { setBody(''); setMsg(null); }, [targetId, targetType]);

  const path = open && targetId
    ? '/admin/notes?targetType=' + targetType + '&targetId=' + encodeURIComponent(targetId)
    : null;
  const res = useResource<{ notes: NoteRow[] }>(path);
  const notes = res.data?.notes ?? [];

  async function addNote() {
    const text = body.trim();
    if (!text || busy) return;
    setBusy('add');
    setMsg(null);
    const out = await adminRequest<{ note?: NoteRow }>('/admin/notes', {
      method: 'POST',
      body: { targetType, targetId, body: text },
    });
    setBusy('');
    if (out.ok) {
      setBody('');
      setMsg({ text: tr('adminNotesAdded'), tone: 'ok' });
      res.retry();
    } else {
      setMsg({ text: out.error ?? tr('adminNotesAddFailed'), tone: 'error' });
    }
  }

  async function removeNote(id: string) {
    if (busy) return;
    if (!(await confirm(tr('adminNotesDeleteConfirm')))) return;
    setBusy(id);
    setMsg(null);
    const out = await adminRequest('/admin/notes/' + id, { method: 'DELETE' });
    setBusy('');
    if (out.ok) {
      setMsg({ text: tr('adminNotesDeleted'), tone: 'ok' });
      res.retry();
    } else {
      setMsg({ text: out.error ?? tr('adminNotesDeleteFailed'), tone: 'error' });
    }
  }

  return (
    <div style={{
      display: 'grid',
      gap: 8,
      border: '1px solid var(--border)',
      borderRadius: 12,
      padding: '10px 12px',
      background: 'color-mix(in srgb, var(--fg) 2%, transparent)',
    }}>
      {dialog}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <button
          type="button"
          className="adm-btn"
          data-size="sm"
          data-variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {tr('adminNotesTitle')}{res.data ? ' · ' + num(notes.length) : ''}
        </button>
      </div>

      {open && (
        <>
          <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
          {res.status === 'loading' && notes.length === 0 && (
            <AdminLoading status={res.status} hasData={false} />
          )}
          {res.data !== null && notes.length === 0 && (
            <p style={{ ...muted, margin: 0 }}>{tr('adminNotesEmpty')}</p>
          )}
          {notes.length > 0 && (
            <ul className="adm-list">
              {notes.map((n) => (
                <li key={n.id} className="adm-list-item" style={{ cursor: 'default', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ display: 'grid', gap: 3, minWidth: 0, flex: 1 }}>
                    <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--fg)', fontSize: 13 }} dir="auto">
                      {n.body}
                    </div>
                    <div style={muted}>
                      {n.authorName || '—'} · {dateTime(n.createdAt)}
                    </div>
                  </div>
                  {canNote && (
                    <button
                      type="button"
                      className="adm-btn"
                      data-size="sm"
                      data-variant="ghost"
                      disabled={busy === n.id}
                      onClick={() => void removeNote(n.id)}
                      style={{ color: 'var(--danger-fg)' }}
                    >
                      {busy === n.id ? '…' : tr('adminNotesDelete')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {canNote ? (
            <div style={{ display: 'grid', gap: 8 }}>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={tr('adminNotesPlaceholder')}
                aria-label={tr('adminNotesPlaceholder')}
                dir="auto"
                rows={2}
                maxLength={2000}
                style={{ ...input, width: '100%', minHeight: 70, resize: 'vertical', padding: '8px 10px' }}
              />
              <button
                type="button"
                style={{ ...btn, justifySelf: 'start' }}
                disabled={busy === 'add' || !body.trim()}
                onClick={() => void addNote()}
              >
                {busy === 'add' ? tr('adminNotesAdding') : tr('adminNotesAdd')}
              </button>
            </div>
          ) : (
            <p style={{ ...muted, margin: 0 }}>{tr('adminNotesReadOnly')}</p>
          )}

          {msg && (
            <p
              role={msg.tone === 'error' ? 'alert' : 'status'}
              style={{
                margin: 0,
                fontSize: 12.5,
                fontWeight: 600,
                color: msg.tone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)',
              }}
            >
              {msg.text}
            </p>
          )}
        </>
      )}
    </div>
  );
}
