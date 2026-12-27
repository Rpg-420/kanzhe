'use client';

/**
 * /admin/backups — snapshots: create one, download one, restore one.
 * Reads only `/admin/backups`.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../../i18n';
import { useDialog } from '../../use-dialog';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, h2, input, muted, srOnly, table, td, th } from '../admin-ui';
import type { BackupRow } from '../types';

/** Shape of `POST /admin/backups/:name/restore` (see apps/api/src/backup.ts). */
interface RestoreReport {
  dryRun: boolean;
  mode: 'merge' | 'replace';
  backup: { version: number; createdAt: string; encrypted: boolean; restorable: boolean };
  tables: Array<{ table: string; inBackup: number; existing: number; written: number }>;
  usersNeedingReset: string[];
}

const rowsIn = (report: RestoreReport, key: 'inBackup' | 'written') =>
  report.tables.reduce((sum, row) => sum + row[key], 0);

export default function BackupsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const allowed = canRead('backup');
  const res = useResource<{ backups?: BackupRow[]; retentionKeep?: number }>(allowed ? '/admin/backups' : null);
  const backups = res.data?.backups ?? [];
  const [retention, setRetention] = useState('');
  const [retentionInit, setRetentionInit] = useState(false);
  useEffect(() => {
    if (retentionInit || !res.data || typeof res.data.retentionKeep !== 'number') return;
    // Hydrate once, without clobbering what the operator is typing.
    setRetention(String(res.data.retentionKeep));
    setRetentionInit(true);
  }, [res.data, retentionInit]);
  const writable = canWrite('backup');
  // Confirm the restore in an in-app dialog so Escape/focus behave like the
  // other overlays (useDialog) instead of relying on a native prompt.
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [dryReport, setDryReport] = useState<RestoreReport | null>(null);
  const [confirmName, setConfirmName] = useState('');
  const [replacePhrase, setReplacePhrase] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialog(dialogRef, restoreTarget !== null, () => setRestoreTarget(null));

  async function createBackup() {
    if (busy) return;
    setBusy('backup');
    setMsg('');
    const out = await adminRequest<{ file?: string }>('/admin/backups', { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgBackupCreated', { file: out.data?.file ?? tr('dash') }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function downloadBackup(name: string) {
    const ok = await adminDownload(`/admin/backups/${encodeURIComponent(name)}`, name);
    if (!ok) setMsg(tr('msgDownloadFailed'), 'error');
  }

  async function saveRetention() {
    const keep = Number(retention.trim());
    if (!retention.trim() || !Number.isInteger(keep) || keep < 1 || keep > 100) {
      setMsg(tr('adminBackupRetentionInvalid'), 'error');
      return;
    }
    setBusy('retention');
    setMsg('');
    const out = await adminRequest<{ retentionKeep?: number }>('/admin/backups/retention', {
      method: 'POST',
      body: { keep },
    });
    setBusy('');
    setMsg(out.ok ? tr('adminBackupRetentionSaved') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
  }

  async function deleteBackup(name: string) {
    if (busy) return;
    if (!(await confirm(tr('adminBackupDeleteConfirm', { name })))) return;
    setBusy(`delete:${name}`);
    setMsg('');
    const out = await adminRequest(`/admin/backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('adminBackupDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  /**
   * Restore is the one operation that can overwrite live rows, so it runs the
   * server's dry-run first, shows what would be written, and only proceeds when
   * the operator types the snapshot's file name. The server repeats the check.
   */
  async function restoreSnapshot(name: string, mode: 'merge' | 'replace') {
    if (busy) return;
    setBusy(name);
    setMsg('');
    const dry = await adminRequest<RestoreReport>(`/admin/backups/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      body: { dryRun: true, mode },
    });
    setBusy('');
    if (!dry.ok || !dry.data) {
      setMsg(dry.error ?? tr('error'), 'error');
      return;
    }
    // Show the dry-run and ask for the exact file name in a focus-trapped dialog.
    setDryReport(dry.data);
    setConfirmName('');
    setReplacePhrase('');
    setRestoreTarget(name);
  }

  async function performRestore() {
    const name = restoreTarget;
    const report = dryReport;
    if (!name || !report || busy) return;
    setRestoreTarget(null);
    setBusy(name);
    const real = await adminRequest<RestoreReport>(`/admin/backups/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      body: {
        dryRun: false,
        mode: report.mode,
        confirm: name,
        ...(report.mode === 'replace' ? { confirmReplace: true } : {}),
      },
    });
    setBusy('');
    setMsg(real.ok
      ? tr('restoreDone', { n: num(rowsIn(real.data ?? report, 'written')) })
        + (real.data?.usersNeedingReset?.length
          ? ` ${tr('restoreNeedsReset', { n: num(real.data.usersNeedingReset.length) })}`
          : '')
      : (real.error ?? tr('error')), real.ok ? 'ok' : 'error');
    res.retry();
  }

  const modeLabel = (value: 'merge' | 'replace') => (value === 'replace' ? tr('restoreModeReplace') : tr('restoreModeMerge'));

  function confirmRestore() {
    if (!restoreTarget || !dryReport) return;
    if (confirmName !== restoreTarget || (dryReport.mode === 'replace' && replacePhrase !== 'REPLACE')) {
      setMsg(tr('restoreCancelled'));
      return;
    }
    void performRestore();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection
          title={tr('backupsTitle', { n: num(backups.length) })}
          actions={writable && (
            <button type="button" style={btnGhost} onClick={() => void createBackup()} disabled={busy !== ''}>
              {busy === 'backup' ? '…' : tr('createBackup')}
            </button>
          )}
        >
          <p style={{ ...muted, marginTop: 0 }}>{tr('backupsDesc')}</p>
          {writable && (
            <div className="adm-form-row" style={{ marginBottom: 12 }}>
              <label className="adm-field">
                <span style={muted}>{tr('adminBackupRetention')}</span>
                <input
                  name="retentionKeep"
                  type="number"
                  min={1}
                  max={100}
                  dir="ltr"
                  value={retention}
                  onChange={(e) => setRetention(e.target.value)}
                  disabled={busy === 'retention'}
                  style={{ ...input, maxWidth: 160 }}
                />
                <span style={muted}>{tr('adminBackupRetentionHint')}</span>
              </label>
              <div>
                <button type="button" style={btnGhost} onClick={() => void saveRetention()} disabled={busy === 'retention' || retention === ''}>
                  {tr('adminBackupRetentionSave')}
                </button>
              </div>
            </div>
          )}
          {backups.length === 0 ? <EmptyState title={tr('noBackups')} /> : (
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="backups-caption">
            <caption id="backups-caption" style={srOnly}>{tr('backupsTitle', { n: num(backups.length) })}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colFile')}</th>
              <th scope="col" style={th}>{tr('colSize')}</th>
              <th scope="col" style={th}>{tr('colTime')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{backups.map((b) => (
              <tr key={b.name}>
                <td style={td}><code dir="ltr">{b.name}</code></td>
                <td style={td} className="adm-mono">{tr('adminSizeKilobytes', { n: num(Math.max(1, Math.round(b.bytes / 1024))) })}</td>
                <td style={td}>{dateTime(b.createdAt)}</td>
                <td style={td}>
                  <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void downloadBackup(b.name)}>{tr('download')}</button>{' '}
                  {writable && (
                    <>
                      <button type="button" style={btnGhost} onClick={() => void restoreSnapshot(b.name, 'merge')} disabled={busy !== ''}>
                        {busy === b.name ? '…' : tr('restoreAction')}
                      </button>{' '}
                      <button type="button" style={{ ...btnGhost, color: 'var(--danger-fg)' }} onClick={() => void restoreSnapshot(b.name, 'replace')} disabled={busy !== ''}>
                        {`${tr('restoreAction')}: ${modeLabel('replace')}`}
                      </button>{' '}
                      <button
                        type="button"
                        style={{ ...btnGhost, color: 'var(--danger-fg)' }}
                        onClick={() => void deleteBackup(b.name)}
                        disabled={busy !== ''}
                      >{tr('adminBackupDelete')}</button>
                    </>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
          </div>
          )}
        </AdminSection>
      )}
      {restoreTarget && dryReport && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-dialog-title"
          style={{ position: 'fixed', inset: 0, background: 'color-mix(in srgb, var(--bg) 70%, transparent)', display: 'grid', placeItems: 'center', zIndex: 50 }}
        >
          <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 18, width: 'min(580px, 94vw)', maxHeight: '90vh', overflowY: 'auto' }}>
            <h2 id="restore-dialog-title" style={{ ...h2, marginTop: 0 }}>
              {`${tr('restoreAction')}: ${modeLabel(dryReport.mode)}`}
            </h2>
            <p style={muted}>
              {dryReport.mode === 'replace'
                ? tr('restoreReplacePrompt', { name: restoreTarget })
                : tr('restoreConfirmPrompt', { name: restoreTarget, n: num(rowsIn(dryReport, 'inBackup')) })}
            </p>
            {dryReport.tables.length > 0 && (
              <div className="adm-table-wrap" style={{ maxHeight: 220, overflowY: 'auto', marginBottom: 10 }}>
                <table style={table}>
                  <caption style={srOnly}>{tr('adminBackupRestoreTable')}</caption>
                  <thead><tr>
                    <th scope="col" style={th}>{tr('adminBackupRestoreTable')}</th>
                    <th scope="col" style={th}>{tr('adminBackupRestoreInBackup')}</th>
                    <th scope="col" style={th}>{tr('adminBackupRestoreExisting')}</th>
                    <th scope="col" style={th}>{tr('adminBackupRestoreWritten')}</th>
                  </tr></thead>
                  <tbody>
                    {dryReport.tables.map((row) => (
                      <tr key={row.table}>
                        <td style={td}><code dir="ltr">{row.table}</code></td>
                        <td style={td}>{num(row.inBackup)}</td>
                        <td style={td}>{num(row.existing)}</td>
                        <td style={td}><b>{num(row.written)}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {dryReport.usersNeedingReset.length > 0 && (
              <p style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--warning)' }}>
                {tr('restoreNeedsReset', { n: num(dryReport.usersNeedingReset.length) })}
              </p>
            )}
            <input
              autoFocus
              name="confirmBackupName"
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              aria-label={`${tr('colFile')}: ${restoreTarget}`}
              placeholder={restoreTarget}
              autoComplete="off"
              dir="ltr"
              style={{ ...input, marginBottom: 10 }}
            />
            {dryReport.mode === 'replace' && (
              <input
                name="confirmReplacePhrase"
                value={replacePhrase}
                onChange={(e) => setReplacePhrase(e.target.value)}
                aria-label="REPLACE"
                placeholder="REPLACE"
                autoComplete="off"
                dir="ltr"
                style={{ ...input, marginBottom: 10, borderColor: 'var(--danger-fg)' }}
              />
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button style={btnGhost} onClick={() => setRestoreTarget(null)}>{tr('cancel')}</button>
              <button
                style={{
                  ...btn,
                  ...(dryReport.mode === 'replace'
                    ? {
                      background: 'color-mix(in srgb, var(--danger) 16%, transparent)',
                      color: 'var(--danger-fg, var(--danger))',
                      borderColor: 'color-mix(in srgb, var(--danger) 45%, var(--border))',
                    }
                    : {}),
                }}
                disabled={confirmName !== restoreTarget || (dryReport.mode === 'replace' && replacePhrase !== 'REPLACE')}
                onClick={confirmRestore}
              >
                {tr('restoreAction')}
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmDialog}
    </AdminGate>
  );
}
