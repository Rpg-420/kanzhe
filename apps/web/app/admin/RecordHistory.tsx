'use client';

/**
 * Per-record audit history.
 *
 * Reads `/admin/audit?targetType=&targetId=` and lists every logged change for
 * one record (a user, a track, …). Only admins with the `audit` read scope get
 * a request; everyone else sees nothing instead of a 403 banner.
 */
import { useLocale } from '../i18n';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { useAdmin } from './admin-context';
import { EmptyState, muted } from './admin-ui';
import type { AuditRow } from './types';

export default function RecordHistory({
  targetType,
  targetId,
  limit = 20,
}: {
  targetType: string;
  targetId: string;
  limit?: number;
}) {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead } = useAdmin();
  const allowed = canRead('audit');
  const query = allowed && targetType && targetId
    ? `/admin/audit?targetType=${encodeURIComponent(targetType)}&targetId=${encodeURIComponent(targetId)}&limit=${limit}`
    : null;
  const res = useResource<{ entries?: AuditRow[]; total?: number }>(query);
  if (!allowed) return null;

  if (res.status === 'loading' || res.status === 'idle') {
    return (
      <div style={{ display: 'grid', gap: 8 }}>
        {[0, 1, 2].map((i) => <div key={i} className="adm-skeleton" style={{ height: 48, borderRadius: 10 }} />)}
      </div>
    );
  }
  if (res.status !== 'ok') {
    return <ResourceMessage status={res.status} error={res.error} retry={res.retry} />;
  }

  const entries = res.data?.entries ?? [];
  const total = res.data?.total ?? entries.length;
  if (entries.length === 0) {
    return <EmptyState title={tr('adminRecordHistoryEmpty')} />;
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <span style={muted}>{tr('adminRecordHistoryCount', { n: num(total) })}</span>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {entries.map((e) => {
          const detail = { before: e.before ?? null, after: e.after ?? null, meta: e.meta ?? null };
          const hasDetail = detail.before !== null || detail.after !== null || detail.meta !== null;
          return (
            <li key={e.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                <code dir="ltr" style={{ fontSize: 12.5, fontWeight: 700 }}>{e.action}</code>
                <span style={muted}>{dateTime(e.createdAt)}</span>
              </div>
              <span style={muted}>{e.actorEmail ?? '—'}</span>
              {hasDetail && (
                <details>
                  <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--muted)', minHeight: 24 }}>
                    {tr('adminRecordHistoryDetails')}
                  </summary>
                  <pre
                    dir="ltr"
                    style={{
                      margin: '6px 0 0', padding: 8, borderRadius: 8, background: 'var(--bg)',
                      border: '1px solid var(--border)', fontSize: 11.5, overflowX: 'auto', whiteSpace: 'pre-wrap',
                    }}
                  >
                    {JSON.stringify(detail, null, 2)}
                  </pre>
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
