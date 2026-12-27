'use client';

/**
 * /admin/duplicates — same-track clusters with a keep-and-merge action.
 * Reads only `/admin/duplicates`.
 */
import Link from 'next/link';
import { useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btnGhost, srOnly, table, td, th } from '../admin-ui';
import type { DupCluster } from '../types';

export default function DuplicatesPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('tracks');
  const res = useResource<{ clusters?: DupCluster[] }>(allowed ? '/admin/duplicates' : null);
  const dups = res.data?.clusters ?? [];
  const writable = canWrite('tracks');
  const [undoIds, setUndoIds] = useState<string[]>([]);
  /** One retained proposal per exact keep/merge plan; never treat 202 as success. */
  const [approvalIds, setApprovalIds] = useState<Record<string, string>>({});

  async function undoMerge() {
    if (busy) return;
    setBusy('undo');
    setMsg('');
    // Restore one by one and remember what is left: a partial failure must not
    // clear the whole list, or the remaining quarantine rows become unreachable.
    let remaining = [...undoIds];
    for (const id of undoIds) {
      const out = await adminRequest(`/admin/quarantine/${encodeURIComponent(id)}/restore`, { method: 'POST' });
      if (!out.ok) {
        setBusy('');
        setUndoIds(remaining);
        setMsg(out.error ?? tr('error'), 'error');
        res.retry();
        return;
      }
      remaining = remaining.filter((item) => item !== id);
      setUndoIds(remaining);
    }
    setBusy('');
    setMsg(tr('deleteUndone'), 'ok');
    res.retry();
  }

  const approvalStatusLabel = (status: string) => {
    if (status === 'PENDING') return tr('adminStatusPending');
    if (status === 'APPROVED') return tr('adminStatusApproved');
    if (status === 'REJECTED') return tr('adminStatusRejected');
    if (status === 'CONSUMED') return tr('adminStatusConsumed');
    return status;
  };

  async function mergeCluster(cluster: DupCluster, keepId: string) {
    if (busy) return;
    const mergeIds = cluster.tracks.filter((track) => track.id !== keepId).map((track) => track.id);
    if (mergeIds.length === 0) return;
    const keep = cluster.tracks.find((track) => track.id === keepId);
    const approvalKey = `${cluster.key}:${keepId}`;
    const approvalId = approvalIds[approvalKey];
    setBusy(keepId);
    // Dry run first: merging is destructive, so show what will move (and to
    // which title) before touching a row.
    const preview = await adminRequest<{ moved?: { plays?: number; likes?: number } }>('/admin/duplicates/merge', {
      method: 'POST',
      body: { keepId, mergeIds, dryRun: true },
    });
    setBusy('');
    if (!preview.ok) {
      setMsg(preview.error ?? tr('error'), 'error');
      return;
    }
    const moved = preview.data?.moved ?? {};
    const confirmed = await confirm(tr('mergeConfirm', {
      title: keep?.title ?? '',
      n: num(mergeIds.length),
      plays: num(moved.plays ?? 0),
      likes: num(moved.likes ?? 0),
    }));
    if (!confirmed) return;
    setBusy(keepId);
    const out = await adminRequest<{
      merged?: number;
      quarantinedIds?: string[];
      keep?: { title?: string };
      requiresApproval?: boolean;
      approvalId?: string;
      status?: string;
    }>('/admin/duplicates/merge', {
      method: 'POST',
      body: approvalId ? { keepId, mergeIds, approvalId } : { keepId, mergeIds },
    });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    // HTTP 202 is only a proposal. Keep its id so a later click can execute the
    // exact same plan after another admin approves it; merged=0 would be a lie.
    if (out.data?.requiresApproval) {
      const proposedId = out.data.approvalId ?? '';
      if (!proposedId) {
        setMsg(out.error ?? tr('error'), 'error');
        return;
      }
      setApprovalIds((prev) => ({ ...prev, [approvalKey]: proposedId }));
      setMsg(tr('approvalMergePending', { id: proposedId, status: approvalStatusLabel(out.data.status ?? 'PENDING') }));
      return;
    }
    if (out.data?.quarantinedIds?.length) setUndoIds(out.data.quarantinedIds);
    setApprovalIds((prev) => {
      const next = { ...prev };
      delete next[approvalKey];
      return next;
    });
    setMsg(typeof out.data?.merged === 'number'
      ? tr('msgMerged', { n: num(out.data.merged), title: out.data.keep?.title ?? keep?.title ?? '' })
      : tr('msgFormOk', { label: out.data?.keep?.title ?? keep?.title ?? tr('keepMerge') }), 'ok');
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('duplicatesTitle', { n: num(dups.length) })}>
          {undoIds.length > 0 && (
            <p style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--accent)', fontSize: 13 }}>
              <span>{tr('undoDeletePrompt')}</span>
              <button type="button" style={btnGhost} disabled={busy === 'undo'} onClick={() => void undoMerge()}>
                {busy === 'undo' ? '…' : tr('undo')}
              </button>
              <button type="button" style={btnGhost} disabled={busy === 'undo'} onClick={() => setUndoIds([])}>{tr('close')}</button>
            </p>
          )}
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>{tr('duplicatesDesc')}</p>
          {dups.length === 0 && <EmptyState title={tr('noDuplicates')} />}
          {dups.map((c) => (
            <div key={c.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
                            <div className="adm-table-wrap">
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
                    <td style={td}><span dir="ltr">{track.source}</span></td>
                    <td style={td}>{track.hasStream ? `${num(track.bitrate)}k` : tr('dash')}</td>
                    <td style={td}>{num(track.plays)}/{num(track.likes)}/{num(track.inPlaylists)}</td>
                    <td style={td}>
                      {writable && (
                        <button type="button" style={btnGhost} disabled={busy === track.id} onClick={() => void mergeCluster(c, track.id)}>
                          {busy === track.id ? '…' : tr('keepMerge')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
              </div>
              {Object.entries(approvalIds).filter(([key]) => key.startsWith(`${c.key}:`)).map(([key, id]) => (
                <p key={key} style={{ color: 'var(--accent)', fontSize: 12, margin: '8px 0 0' }}>
                  <code dir="ltr">{id}</code>{' '}
                  <Link href={`/admin/approvals?id=${encodeURIComponent(id)}`}>{tr('adminApprovalOpen')}</Link>
                </p>
              ))}
            </div>
          ))}
        </AdminSection>
      )}
    </AdminGate>
  );
}
