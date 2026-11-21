'use client';

/**
 * /admin/backups — snapshots: create one, download one, restore one.
 * Reads only `/admin/backups`.
 */
import { useRef, useState } from 'react';
import { useLocale } from '../../i18n';
import { useDialog } from '../../use-dialog';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, h2, input, muted, srOnly, table, td, th } from '../admin-ui';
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
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('backup');
  const res = useResource<{ backups?: BackupRow[] }>(allowed ? '/admin/backups' : null);
  const backups = res.data?.backups ?? [];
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
    setBusy('backup');
    setMsg('');
    const out = await adminRequest<{ file?: string }>('/admin/backups', { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgBackupCreated', { file: out.data?.file ?? tr('dash') }) : (out.error ?? tr('error')));
    res.retry();
  }

  async function downloadBackup(name: string) {
    const ok = await adminDownload(`/admin/backups/${encodeURIComponent(name)}`, name);
    if (!ok) setMsg(tr('msgDownloadFailed'));
  }

  /**
   * Restore is the one operation that can overwrite live rows, so it runs the
   * server's dry-run first, shows what would be written, and only proceeds when
   * the operator types the snapshot's file name. The server repeats the check.
   */
  async function restoreSnapshot(name: string, mode: 'merge' | 'replace') {
    setBusy(name);
    setMsg('');
    const dry = await adminRequest<RestoreReport>(`/admin/backups/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      body: { dryRun: true, mode },
    });
    setBusy('');
    if (!dry.ok || !dry.data) {
      setMsg(dry.error ?? tr('error'));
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
    if (!name || !report) return;
    setRestoreTarget(null);
    setBusy(name);
    const real = await adminRequest<RestoreReport>(`/admin/backups/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      body: { dryRun: false, mode: report.mode, confirm: name },
    });
    setBusy('');
    setMsg(real.ok
      ? tr('restoreDone', { n: num(rowsIn(real.data ?? report, 'written')) })
        + (real.data?.usersNeedingReset?.length
          ? ` ${tr('restoreNeedsReset', { n: num(real.data.usersNeedingReset.length) })}`
          : '')
      : (real.error ?? tr('error')));
    res.retry();
  }

  function confirmRestore() {
    if (!restoreTarget || !dryReport) return;
    if (confirmName !== restoreTarget || (dryReport.mode === 'replace' && replacePhrase !== 'REPLACE')) {
      setMsg(locale === 'fa' ? 'لغو شد — بازیابی انجام نشد.' : 'Cancelled — no restore was performed.');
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
            <button style={btnGhost} onClick={() => void createBackup()} disabled={busy === 'backup'}>
              {busy === 'backup' ? '…' : tr('createBackup')}
            </button>
          )}
        >
          <p style={{ ...muted, marginTop: 0 }}>{tr('backupsDesc')}</p>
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
                <td style={{ ...td, direction: 'ltr' }}>{b.name}</td>
                <td style={td}>{num(Math.max(1, Math.round(b.bytes / 1024)))} KB</td>
                <td style={td}>{dateTime(b.createdAt)}</td>
                <td style={td}>
                  <button style={btnGhost} onClick={() => void downloadBackup(b.name)}>{tr('download')}</button>{' '}
                  {writable && (
                    <>
                      <button style={btnGhost} onClick={() => void restoreSnapshot(b.name, 'merge')} disabled={busy === b.name}>
                        {busy === b.name ? '…' : tr('restoreAction')}
                      </button>{' '}
                      <button style={{ ...btnGhost, color: '#e05565' }} onClick={() => void restoreSnapshot(b.name, 'replace')} disabled={busy === b.name}>
                        {`${tr('restoreAction')}: replace`}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
          {backups.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noBackups')}</span>}
        </AdminSection>
      )}
      {restoreTarget && dryReport && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-dialog-title"
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', display: 'grid', placeItems: 'center', zIndex: 50 }}
        >
          <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 18, maxWidth: 440 }}>
            <h2 id="restore-dialog-title" style={{ ...h2, marginTop: 0 }}>
              {`${tr('restoreAction')}: ${dryReport.mode}`}
            </h2>
            <p style={muted}>
              {dryReport.mode === 'replace'
                ? (locale === 'fa'
                  ? `حالت replace پیش از بازیابی «${restoreTarget}» همهٔ ردیف‌های جداول پشتیبان را پاک می‌کند. نام فایل و سپس REPLACE را برای تأیید نهایی بنویسید.`
                  : `Replace mode deletes every row in the snapshotted tables before restoring “${restoreTarget}”. Type both the exact file name and REPLACE for final confirmation.`)
                : tr('restoreConfirmPrompt', { name: restoreTarget, n: num(rowsIn(dryReport, 'inBackup')) })}
            </p>
            <input
              autoFocus
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              aria-label={`${tr('colFile')}: ${restoreTarget}`}
              dir="ltr"
              style={{ ...input, marginBottom: 10 }}
            />
            {dryReport.mode === 'replace' && (
              <input
                value={replacePhrase}
                onChange={(e) => setReplacePhrase(e.target.value)}
                aria-label="REPLACE"
                placeholder="REPLACE"
                dir="ltr"
                style={{ ...input, marginBottom: 10, borderColor: '#e05565' }}
              />
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button style={btnGhost} onClick={() => setRestoreTarget(null)}>{tr('cancel')}</button>
              <button
                style={{ ...btn, ...(dryReport.mode === 'replace' ? { background: '#e05565', color: '#fff' } : {}) }}
                disabled={confirmName !== restoreTarget || (dryReport.mode === 'replace' && replacePhrase !== 'REPLACE')}
                onClick={confirmRestore}
              >
                {tr('restoreAction')}
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminGate>
  );
}
