'use client';

/**
 * /admin/rooms — monitor active Listen Together rooms and force-close if needed.
 */
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btnGhost, btn, muted, row } from '../admin-ui';

interface AdminRoomRow {
  id: string;
  code: string;
  title: string;
  createdAt: string;
  host: { id: string; displayName: string };
  memberCount: number;
  onlineCount: number;
  queueCount: number;
  messageCount: number;
}

export default function AdminRoomsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('moderation');
  const writable = canWrite('moderation');

  const res = useResource<{ rooms?: AdminRoomRow[]; total?: number }>(allowed ? '/admin/rooms' : null);
  const rooms = res.data?.rooms ?? [];
  const total = res.data?.total ?? rooms.length;

  async function closeRoom(room: AdminRoomRow) {
    if (busy === room.id) return;
    if (!(await confirm(tr('adminCloseRoomConfirm', { title: room.title, code: room.code })))) return;
    setBusy(room.id);
    setMsg('');
    const out = await adminRequest(`/admin/rooms/${room.id}`, { method: 'DELETE' });
    setBusy('');
    if (out.ok) {
      setMsg(tr('adminRoomClosed', { title: room.title }));
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection
          title={`${tr('adminNavRooms')} (${num(rooms.length)})`}
          actions={(
            <div className="adm-inline" style={{ gap: 8, flexWrap: 'wrap' }}>
              {total > rooms.length && (
                <span style={muted}>{tr('adminShownOfTotal', { shown: num(rooms.length), total: num(total) })}</span>
              )}
              <button type="button" style={btn} onClick={() => res.retry()}>{tr('adminRefresh')}</button>
            </div>
          )}
        >
          {rooms.length === 0 ? (
            <EmptyState title={tr('adminNoActiveRooms')} />
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
              {rooms.map((r) => (
                <li key={r.id} style={row}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>
                      {r.title}{' '}
                      <span style={{ color: 'var(--accent)', fontSize: 12 }} dir="ltr">#{r.code}</span>
                    </div>
                    <div style={{ ...muted, fontSize: 12, marginTop: 2 }}>
                      {tr('adminRoomMeta', { host: r.host.displayName, online: num(r.onlineCount), members: num(r.memberCount), queue: num(r.queueCount), messages: num(r.messageCount), when: dateTime(r.createdAt) })}
                    </div>
                  </div>
                  {writable && (
                    <button
                      type="button"
                      style={btnGhost}
                      disabled={busy === r.id}
                      onClick={() => void closeRoom(r)}
                    >
                      {busy === r.id ? '…' : tr('closeRoomAction')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </AdminSection>
      )}
      {dialog}
    </AdminGate>
  );
}
