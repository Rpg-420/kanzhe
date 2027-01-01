'use client';

/**
 * /admin/tasks - the team workbench.
 *
 * Any admin can read the shared task list (the API scopes assistant
 * suggestions to what the caller can read). Any admin with write on at least
 * one module can create tasks, change status/priority/assignee or delete them.
 * Jalali due dates are converted here; the API stores UTC ISO timestamps.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { MessageKey } from '@kanzhe/core';
import { toGregorian } from '@kanzhe/core';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btn, cellSelect, input, muted, statCard,
  statGrid, statValue,
} from '../admin-ui';

type Priority = 'low' | 'normal' | 'high';
type Status = 'open' | 'done';

interface TaskRow {
  id: string;
  title: string;
  note: string | null;
  href: string | null;
  module: string | null;
  priority: Priority;
  status: Status;
  assigneeId: string | null;
  assigneeName: string | null;
  dueAt: string | null;
  createdBy: string | null;
  sourceKey: string | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Suggestion {
  id: string;
  severity: 'bad' | 'warn' | 'info';
  href: string;
  count: number;
  sourceKey: string;
}

interface TasksPayload {
  tasks: TaskRow[];
  admins: Array<{ id: string; displayName: string }>;
  suggestions: Suggestion[];
  counts: { open: number; done: number; overdue: number };
  generatedAt: string;
}

const ITEM_TITLE: Record<string, MessageKey> = {
  maintenance: 'adminAssistantItemMaintenance',
  jobs: 'adminAssistantItemJobs',
  downloads: 'adminAssistantItemDownloads',
  reports: 'adminAssistantItemReports',
  approvals: 'adminAssistantItemApprovals',
  ingest: 'adminAssistantItemIngest',
  'backup-none': 'adminAssistantItemBackupNone',
  'backup-stale': 'adminAssistantItemBackupStale',
  'catalogue-unverified': 'adminAssistantItemCatalogueUnverified',
  'catalogue-covers': 'adminAssistantItemCatalogueCovers',
};
const ITEM_HINT: Record<string, MessageKey> = {
  maintenance: 'adminAssistantHintMaintenance',
  jobs: 'adminAssistantHintJobs',
  downloads: 'adminAssistantHintDownloads',
  reports: 'adminAssistantHintReports',
  approvals: 'adminAssistantHintApprovals',
  ingest: 'adminAssistantHintIngest',
  'backup-none': 'adminAssistantHintBackupNone',
  'backup-stale': 'adminAssistantHintBackupStale',
  'catalogue-unverified': 'adminAssistantHintCatalogueUnverified',
  'catalogue-covers': 'adminAssistantHintCatalogueCovers',
};
const PRIORITY_KEYS: Record<Priority, MessageKey> = {
  low: 'adminTasksPriorityLow',
  normal: 'adminTasksPriorityNormal',
  high: 'adminTasksPriorityHigh',
};
const PRIORITY_TONE: Record<Priority, 'ok' | 'warn' | 'bad'> = {
  low: 'ok',
  normal: 'warn',
  high: 'bad',
};

function latinDigits(value: string): string {
  return value
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

function parseJalaliDay(value: string): string | null {
  const latin = latinDigits(value).trim();
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(latin);
  if (!match) return null;
  try {
    const g = toGregorian(Number(match[1]), Number(match[2]), Number(match[3]));
    const pad = (n: number) => String(n).padStart(2, '0');
    return g.getFullYear() + '-' + pad(g.getMonth() + 1) + '-' + pad(g.getDate());
  } catch {
    return null;
  }
}

/** End of the Tehran day (~23:59) expressed in UTC, so it is not overdue early. */
const dueIso = (isoDay: string) => isoDay + 'T20:30:00.000Z';

export default function TasksPage() {
  const { t: tr, num, date } = useLocale();
  const { perms, readableModules } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = readableModules.length > 0;
  const writable = useMemo(
    () => Object.keys(perms).some((m) => (perms[m] ?? []).includes('write')),
    [perms],
  );

  const res = useResource<TasksPayload>(allowed ? '/admin/tasks' : null);
  const data = res.data;
  const tasks = data?.tasks ?? [];

  const [tab, setTab] = useState<Status>('open');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');
  const [assigneeId, setAssigneeId] = useState('');
  const [dueInput, setDueInput] = useState('');
  const [href, setHref] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  useEffect(() => { setMsg(null); }, [tab]);

  const visible = tasks.filter((t) => t.status === tab);
  const now = Date.now();

  async function createTask(body: Record<string, unknown>): Promise<boolean> {
    const out = await adminRequest<{ task?: TaskRow }>('/admin/tasks', { method: 'POST', body });
    if (out.ok) {
      setMsg({ text: tr('adminTasksCreated'), tone: 'ok' });
      res.retry();
      return true;
    }
    const text = out.error === 'already_converted'
      ? tr('adminTasksAlreadyConverted')
      : (out.error ?? tr('adminTasksCreateFailed'));
    setMsg({ text, tone: 'error' });
    return false;
  }

  async function submitNew(e: React.FormEvent) {
    e.preventDefault();
    if (creating || !writable) return;
    if (!title.trim()) {
      setMsg({ text: tr('adminTasksTitleRequired'), tone: 'error' });
      return;
    }
    let dueAt: string | null = null;
    if (dueInput.trim()) {
      const day = parseJalaliDay(dueInput);
      if (!day) {
        setMsg({ text: tr('adminTasksDueInvalid'), tone: 'error' });
        return;
      }
      dueAt = dueIso(day);
    }
    setCreating(true);
    setMsg(null);
    const ok = await createTask({
      title: title.trim(),
      note: note.trim() || null,
      priority,
      assigneeId: assigneeId || null,
      dueAt,
      href: href.trim() || null,
    });
    setCreating(false);
    if (ok) {
      setTitle('');
      setNote('');
      setPriority('normal');
      setAssigneeId('');
      setDueInput('');
      setHref('');
    }
  }

  async function promote(item: Suggestion) {
    if (busyId || !writable) return;
    setBusyId('s:' + item.sourceKey);
    setMsg(null);
    const titleKey = ITEM_TITLE[item.id];
    const hintKey = ITEM_HINT[item.id];
    await createTask({
      title: titleKey ? tr(titleKey, { n: num(item.count) }) : item.id,
      note: hintKey ? tr(hintKey, { n: num(item.count) }) : null,
      priority: item.severity === 'bad' ? 'high' : item.severity === 'warn' ? 'normal' : 'low',
      href: item.href,
      sourceKey: item.sourceKey,
    });
    setBusyId('');
  }

  async function patchTask(id: string, patch: Record<string, unknown>) {
    if (busyId) return;
    setBusyId(id);
    setMsg(null);
    const out = await adminRequest('/admin/tasks/' + id, { method: 'PATCH', body: patch });
    setBusyId('');
    setMsg(out.ok
      ? { text: tr('adminTasksUpdated'), tone: 'ok' }
      : { text: out.error ?? tr('adminTasksUpdateFailed'), tone: 'error' });
    if (out.ok) res.retry();
  }

  async function removeTask(task: TaskRow) {
    if (busyId) return;
    if (!(await confirm(tr('adminTasksDeleteConfirm', { title: task.title })))) return;
    setBusyId(task.id);
    setMsg(null);
    const out = await adminRequest('/admin/tasks/' + task.id, { method: 'DELETE' });
    setBusyId('');
    setMsg(out.ok
      ? { text: tr('adminTasksDeleted'), tone: 'ok' }
      : { text: out.error ?? tr('adminTasksDeleteFailed'), tone: 'error' });
    if (out.ok) res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data && (
        <>
          <div style={statGrid}>
            <div style={statCard}>
              <div style={{ ...muted, fontWeight: 600 }}>{tr('adminTasksTabOpen')}</div>
              <div style={statValue}>{num(data.counts.open)}</div>
            </div>
            <div style={statCard}>
              <div style={{ ...muted, fontWeight: 600 }}>{tr('adminTasksCountOverdue')}</div>
              <div style={{ ...statValue, color: data.counts.overdue > 0 ? 'var(--danger-fg)' : undefined }}>
                {num(data.counts.overdue)}
              </div>
            </div>
            <div style={statCard}>
              <div style={{ ...muted, fontWeight: 600 }}>{tr('adminTasksCountDone')}</div>
              <div style={statValue}>{num(data.counts.done)}</div>
            </div>
          </div>

          {data.suggestions.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <AdminSection title={tr('adminTasksSuggestions')}>
                <ul className="adm-list">
                  {data.suggestions.map((item) => {
                    const titleKey = ITEM_TITLE[item.id];
                    const hintKey = ITEM_HINT[item.id];
                    const promoting = busyId === 's:' + item.sourceKey;
                    return (
                      <li key={item.sourceKey} className="adm-list-item" style={{ cursor: 'default', alignItems: 'flex-start' }}>
                        <span style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                          <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <Badge tone={item.severity === 'bad' ? 'bad' : item.severity === 'warn' ? 'warn' : 'ok'}>
                              {titleKey ? tr(titleKey, { n: num(item.count) }) : item.id}
                            </Badge>
                            {item.count > 1 && <span className="adm-mono">{num(item.count)}</span>}
                          </span>
                          {hintKey && (
                            <span style={{ ...muted, fontSize: 12.5 }}>{tr(hintKey, { n: num(item.count) })}</span>
                          )}
                        </span>
                        <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                          <Link href={item.href} style={{ color: 'var(--accent)', fontSize: 13, whiteSpace: 'nowrap' }}>
                            {tr('adminAssistantOpen')}
                          </Link>
                          {writable && (
                            <button
                              type="button"
                              className="adm-btn"
                              data-size="sm"
                              data-variant="ghost"
                              disabled={Boolean(busyId)}
                              onClick={() => void promote(item)}
                            >
                              {promoting ? '…' : tr('adminTasksPromote')}
                            </button>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </AdminSection>
            </div>
          )}

          <div style={{ marginTop: 16 }}>
            <AdminSection title={tr('adminTasksNew')}>
              <p style={{ ...muted, marginTop: 0 }}>{tr('adminTasksDesc')}</p>
              {writable ? (
                <form onSubmit={(e) => void submitNew(e)} style={{ display: 'grid', gap: 12 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminTasksTitleLabel')}
                      <input
                        name="taskTitle"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        maxLength={200}
                        required
                        style={{ ...input, minHeight: 44 }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminTasksPriorityLabel')}
                      <select
                        name="taskPriority"
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as Priority)}
                        style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                      >
                        {(['low', 'normal', 'high'] as const).map((p) => (
                          <option key={p} value={p}>{tr(PRIORITY_KEYS[p])}</option>
                        ))}
                      </select>
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminTasksAssigneeLabel')}
                      <select
                        name="taskAssignee"
                        value={assigneeId}
                        onChange={(e) => setAssigneeId(e.target.value)}
                        style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                      >
                        <option value="">{tr('adminTasksAssigneeNone')}</option>
                        {data.admins.map((a) => (
                          <option key={a.id} value={a.id}>{a.displayName}</option>
                        ))}
                      </select>
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminTasksDueLabel')}
                      <input
                        name="taskDue"
                        value={dueInput}
                        onChange={(e) => setDueInput(e.target.value)}
                        inputMode="numeric"
                        placeholder="1405/10/10"
                        dir="ltr"
                        style={{ ...input, minHeight: 44, textAlign: 'start' }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminTasksHrefLabel')}
                      <input
                        name="taskHref"
                        value={href}
                        onChange={(e) => setHref(e.target.value)}
                        placeholder={tr('adminTasksHrefPlaceholder')}
                        dir="ltr"
                        maxLength={500}
                        style={{ ...input, minHeight: 44, textAlign: 'start' }}
                      />
                    </label>
                  </div>
                  <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                    {tr('adminTasksNoteLabel')}
                    <textarea
                      name="taskNote"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      rows={2}
                      maxLength={2000}
                      dir="auto"
                      style={{ ...input, width: '100%', minHeight: 70, resize: 'vertical', padding: '8px 10px' }}
                    />
                  </label>
                  <button type="submit" style={{ ...btn, justifySelf: 'start', minHeight: 44 }} disabled={creating}>
                    {creating ? tr('adminTasksCreating') : tr('adminTasksCreate')}
                  </button>
                </form>
              ) : (
                <p style={{ ...muted, margin: 0 }}>{tr('adminNotesReadOnly')}</p>
              )}
            </AdminSection>
          </div>

          <div style={{ marginTop: 16 }}>
            <AdminSection
              title={tr('adminTasksTitle')}
              actions={
                <div role="tablist" aria-label={tr('adminTasksTitle')} style={{ display: 'flex', gap: 6 }}>
                  {(['open', 'done'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      role="tab"
                      aria-selected={tab === s}
                      className="adm-btn"
                      data-size="sm"
                      data-variant={tab === s ? 'primary' : 'ghost'}
                      onClick={() => setTab(s)}
                    >
                      {tr(s === 'open' ? 'adminTasksTabOpen' : 'adminTasksTabDone')} · {num(s === 'open' ? data.counts.open : data.counts.done)}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="adm-btn"
                    data-size="sm"
                    data-variant="ghost"
                    onClick={() => res.retry()}
                  >
                    {tr('adminErrorsRefresh')}
                  </button>
                </div>
              }
            >
              {msg && (
                <p
                  role={msg.tone === 'error' ? 'alert' : 'status'}
                  style={{
                    margin: '0 0 10px',
                    fontSize: 13,
                    fontWeight: 600,
                    color: msg.tone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)',
                  }}
                >
                  {msg.text}
                </p>
              )}

              {visible.length === 0 ? (
                <EmptyState title={tr(tab === 'open' ? 'adminTasksEmptyOpen' : 'adminTasksEmptyDone')} />
              ) : (
                <div className="adm-scroll-list">
                  <ul className="adm-ops-list">
                    {visible.map((task) => {
                      const overdue = task.status === 'open' && task.dueAt !== null && Date.parse(task.dueAt) < now;
                      const busy = busyId === task.id;
                      return (
                        <li key={task.id} className="adm-op-row">
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', minWidth: 0 }}>
                              <Badge tone={PRIORITY_TONE[task.priority]}>{tr(PRIORITY_KEYS[task.priority])}</Badge>
                              <span style={{ color: 'var(--fg)', fontWeight: 700, overflowWrap: 'anywhere' }}>{task.title}</span>
                              {overdue && <Badge tone="bad">{tr('adminTasksOverdueBadge')}</Badge>}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                              {task.dueAt && <span style={muted}>{tr('adminTasksDueLabel').split('(')[0].trim()}: {date(task.dueAt)}</span>}
                              {task.assigneeName && <span style={muted}>{task.assigneeName}</span>}
                            </div>
                          </div>
                          {task.note && (
                            <div style={{ ...muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12.5 }} dir="auto">
                              {task.note}
                            </div>
                          )}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                            {writable && (
                              <>
                                <select
                                  name={'assignee-' + task.id}
                                  value={task.assigneeId ?? ''}
                                  aria-label={tr('adminTasksAssigneeLabel')}
                                  disabled={Boolean(busyId)}
                                  onChange={(e) => void patchTask(task.id, { assigneeId: e.target.value || null })}
                                  style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                                >
                                  <option value="">{tr('adminTasksAssigneeNone')}</option>
                                  {data.admins.map((a) => (
                                    <option key={a.id} value={a.id}>{a.displayName}</option>
                                  ))}
                                </select>
                                <select
                                  name={'priority-' + task.id}
                                  value={task.priority}
                                  aria-label={tr('adminTasksPriorityLabel')}
                                  disabled={Boolean(busyId)}
                                  onChange={(e) => void patchTask(task.id, { priority: e.target.value })}
                                  style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                                >
                                  {(['low', 'normal', 'high'] as const).map((p) => (
                                    <option key={p} value={p}>{tr(PRIORITY_KEYS[p])}</option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="adm-btn"
                                  data-size="sm"
                                  data-variant="ghost"
                                  disabled={Boolean(busyId)}
                                  onClick={() => void patchTask(task.id, { status: task.status === 'done' ? 'open' : 'done' })}
                                >
                                  {busy ? '…' : tr(task.status === 'done' ? 'adminTasksStatusReopen' : 'adminTasksStatusDone')}
                                </button>
                                <button
                                  type="button"
                                  className="adm-btn"
                                  data-size="sm"
                                  data-variant="ghost"
                                  disabled={Boolean(busyId)}
                                  onClick={() => void removeTask(task)}
                                  style={{ color: 'var(--danger-fg)' }}
                                >
                                  {tr('adminTasksDelete')}
                                </button>
                              </>
                            )}
                            {task.href && task.href.startsWith('/') && (
                              <Link href={task.href} className="adm-btn" data-size="sm" data-variant="ghost" style={{ textDecoration: 'none' }}>
                                {tr('adminErrorsOpen')}
                              </Link>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </AdminSection>
          </div>
        </>
      )}
    </AdminGate>
  );
}
