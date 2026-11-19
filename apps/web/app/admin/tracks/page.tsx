'use client';

/**
 * /admin/tracks — everything that changes the catalogue: create (URL / folder
 * import, generated playlists), edit, and restore from quarantine.
 * Reads only `/admin/quarantine`; the edit search is a user-triggered `/tracks?q=`.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminPostForm, AdminSection, btn, btnGhost, input, muted, row, twoCols } from '../admin-ui';
import TrackEditor from '../TrackEditor';
import type { EditTrackRow, QuarantineRow } from '../types';

export default function TracksPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const canEdit = canWrite('tracks');
  const canIngest = canWrite('ingest');
  const allowed = canRead('tracks') || canEdit || canIngest;
  const quarantine = useResource<{ items?: QuarantineRow[] }>(canRead('tracks') ? '/admin/quarantine' : null);
  const quarantined = quarantine.data?.items ?? [];
  const [editList, setEditList] = useState<EditTrackRow[]>([]);
  const [searched, setSearched] = useState(false);

  async function findTracks(q: string) {
    setMsg('');
    setSearched(true);
    const out = await adminRequest<{ tracks?: EditTrackRow[] }>(`/tracks?q=${encodeURIComponent(q)}`);
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      return;
    }
    setEditList(out.data?.tracks ?? []);
  }

  async function restoreTrack(id: string) {
    setBusy(id);
    setMsg('');
    const out = await adminRequest(`/admin/quarantine/${id}/restore`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgRestored') : (out.error ?? tr('error')));
    quarantine.retry();
  }

  async function genAutoPlaylists() {
    setBusy('gen');
    setMsg('');
    const out = await adminRequest<{ generated?: Array<{ title: string }> }>('/admin/playlists/generate', { method: 'POST' });
    setBusy('');
    const made = out.data?.generated ?? [];
    setMsg(out.ok
      ? (made.length
        ? tr('msgGenerated', { titles: made.map((m) => m.title).join(tr('listSeparator')) })
        : tr('msgNotEnoughPlays'))
      : (out.error ?? tr('error')));
  }

  return (
    <AdminGate allow={allowed}>
      {(canIngest || canEdit) && (
        <AdminSection title={tr('ingestTitle')}>
          {canIngest && (
            <div style={twoCols}>
              <AdminPostForm path="/tracks/import-url" label={tr('addByUrl')}
                fields={[{ name: 'title', ph: tr('fieldTitle') }, { name: 'artistName', ph: tr('fieldArtist') }, { name: 'streamUrl', ph: tr('fieldStreamUrl') }]} />
              <AdminPostForm path="/admin/import-dir" label={tr('importDir')}
                fields={[{ name: 'dir', ph: tr('fieldDir') }]} />
            </div>
          )}
          {canEdit && (
            <button style={{ ...btnGhost, marginTop: 10 }} onClick={() => void genAutoPlaylists()} disabled={busy === 'gen'}>
              {busy === 'gen' ? '…' : tr('generatePlaylists')}
            </button>
          )}
        </AdminSection>
      )}

      {canEdit && (
        <AdminSection title={tr('editTracks')}>
          <form onSubmit={(e) => {
            e.preventDefault();
            const q = new FormData(e.currentTarget).get('q') as string;
            void findTracks(q);
          }} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <input name="q" aria-label={tr('searchToEdit')} placeholder={tr('searchToEdit')} style={input} />
            <button style={btn}>{tr('findAction')}</button>
          </form>
          <div style={{ display: 'grid', gap: 8 }}>
            {editList.map((track) => (
              <TrackEditor key={track.id} t={track} />
            ))}
            {searched && editList.length === 0 && (
              <p style={{ ...muted, margin: 0 }}>{tr('noResults')}</p>
            )}
          </div>
        </AdminSection>
      )}

      {canRead('tracks') && (
        <>
          <AdminLoading status={quarantine.status} hasData={quarantine.data !== null} />
          <ResourceMessage status={quarantine.status} error={quarantine.error} retry={quarantine.retry} />
          {quarantine.data !== null && (
            <AdminSection title={tr('quarantineTitle', { n: num(quarantined.length) })}>
              <p style={{ ...muted, marginTop: 0 }}>{tr('quarantineDesc')}</p>
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
                {quarantined.map((q) => (
                  <li key={q.id} style={row}>
                    <span><b>{q.title}</b> — <span style={{ color: 'var(--muted)' }}>{q.artistName}</span></span>
                    {canEdit && (
                      <button style={btnGhost} disabled={busy === q.id} onClick={() => void restoreTrack(q.id)}>{tr('restoreAction')}</button>
                    )}
                  </li>
                ))}
                {quarantined.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('emptyText')}</li>}
              </ul>
            </AdminSection>
          )}
        </>
      )}
    </AdminGate>
  );
}
