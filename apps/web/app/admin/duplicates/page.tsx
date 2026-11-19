'use client';

/**
 * /admin/duplicates — same-track clusters with a keep-and-merge action.
 * Reads only `/admin/duplicates`.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btnGhost, srOnly, table, td, th } from '../admin-ui';
import type { DupCluster } from '../types';

export default function DuplicatesPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('tracks');
  const res = useResource<{ clusters?: DupCluster[] }>(allowed ? '/admin/duplicates' : null);
  const dups = res.data?.clusters ?? [];
  const writable = canWrite('tracks');
  const [undoIds, setUndoIds] = useState<string[]>([]);

  async function undoMerge() {
    for (const id of undoIds) {
      const res = await adminRequest(`/admin/quarantine/${encodeURIComponent(id)}/restore`, { method: 'POST' });
      if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    }
    setUndoIds([]);
    setMsg(tr('deleteUndone'));
    res.retry();
  }

  async function mergeCluster(cluster: DupCluster, keepId: string) {
    const mergeIds = cluster.tracks.filter((track) => track.id !== keepId).map((track) => track.id);
    if (mergeIds.length === 0) return;
    const keep = cluster.tracks.find((track) => track.id === keepId);
    setBusy(keepId);
    // Dry run first: merging is destructive, so show what will move (and to
    // which title) before touching a row.
    const preview = await adminRequest<{ moved?: { plays?: number; likes?: number } }>('/admin/duplicates/merge', {
      method: 'POST',
      body: { keepId, mergeIds, dryRun: true },
    });
    setBusy('');
    if (!preview.ok) {
      setMsg(preview.error ?? tr('error'));
      return;
    }
    const moved = preview.data?.moved ?? {};
    const confirmed = window.confirm(tr('mergeConfirm', {
      title: keep?.title ?? '',
      n: num(mergeIds.length),
      plays: num(moved.plays ?? 0),
      likes: num(moved.likes ?? 0),
    }));
    if (!confirmed) return;
    setBusy(keepId);
    const out = await adminRequest<{ merged?: number; quarantinedIds?: string[]; keep?: { title?: string } }>('/admin/duplicates/merge', {
      method: 'POST',
      body: { keepId, mergeIds },
    });
    setBusy('');
    if (out.ok && out.data?.quarantinedIds?.length) setUndoIds(out.data.quarantinedIds);
    setMsg(out.ok
      ? tr('msgMerged', { n: num(out.data?.merged ?? 0), title: out.data?.keep?.title ?? keep?.title ?? '' })
      : (out.error ?? tr('error')));
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('duplicatesTitle', { n: num(dups.length) })}>
          {undoIds.length > 0 && (
            <p style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--accent)', fontSize: 13 }}>
              <span>{tr('undoDeletePrompt')}</span>
              <button style={btnGhost} onClick={() => void undoMerge()}>{tr('undo')}</button>
              <button style={btnGhost} onClick={() => setUndoIds([])}>{tr('close')}</button>
            </p>
          )}
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>{tr('duplicatesDesc')}</p>
          {dups.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noDuplicates')}</span>}
          {dups.map((c) => (
            <div key={c.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
              <table style={table}>
                <caption style={srOnly}>{tr('duplicatesTitle', { n: num(c.tracks.length) })}</caption>
                <thead><tr>
                  <th scope="col" style={th}>{tr('colTitle')}</th>
                  <th scope="col" style={th}>{tr('colArtist')}</th>
                  <th scope="col" style={th}>{tr('colSource')}</th>
                  <th scope="col" style={th}>{tr('colRate')}</th>
                  <th scope="col" style={th}>{tr('colCounts')}</th>
                  <th scope="col" style={th}></th>
                </tr></thead>
                <tbody>{c.tracks.map((track) => (
                  <tr key={track.id}>
                    <td style={td}>{track.title}</td>
                    <td style={td}>{track.artistName}</td>
                    <td style={{ ...td, direction: 'ltr' }}>{track.source}</td>
                    <td style={td}>{track.hasStream ? `${num(track.bitrate)}k` : tr('dash')}</td>
                    <td style={td}>{num(track.plays)}/{num(track.likes)}/{num(track.inPlaylists)}</td>
                    <td style={td}>
                      {writable && (
                        <button style={btnGhost} disabled={busy === track.id} onClick={() => void mergeCluster(c, track.id)}>
                          {busy === track.id ? '…' : tr('keepMerge')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ))}
        </AdminSection>
      )}
    </AdminGate>
  );
}
