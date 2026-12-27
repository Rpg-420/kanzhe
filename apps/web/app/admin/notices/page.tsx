'use client';

/**
 * /admin/notices - in-app announcements shown on the profile notifications
 * list. Composing/editing needs config:write (the API enforces it); preview
 * mirrors the profile card. Audience counts are real user counts computed by
 * the API, not estimates.
 */
import { useMemo, useState } from 'react';
import type { MessageKey } from '@kanzhe/core';
import { toGregorian, toJalali } from '@kanzhe/core';
import { useConfirm } from '../../components/confirm-dialog';
import { IconBell } from '../../components/Icons';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btn, btnGhost, cellSelect, input, muted,
  statCard, statGrid, statValue,
} from '../admin-ui';

type Tone = 'info' | 'success' | 'warning';
type Audience = 'all' | 'verified' | 'unverified' | 'admins';

interface NoticeRow {
  id: string;
  title: string;
  body: string;
  href: string | null;
  tone: Tone;
  audience: Audience;
  startsAt: string;
  endsAt: string | null;
  active: boolean;
  live: boolean;
  audienceCount: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface NoticesPayload {
  notices: NoticeRow[];
  audienceCounts: Record<Audience, number>;
  generatedAt: string;
}

const TONES: Tone[] = ['info', 'success', 'warning'];
const AUDIENCES: Audience[] = ['all', 'verified', 'unverified', 'admins'];
const TONE_KEYS: Record<Tone, MessageKey> = {
  info: 'adminNoticesToneInfo',
  success: 'adminNoticesToneSuccess',
  warning: 'adminNoticesToneWarning',
};
const AUDIENCE_KEYS: Record<Audience, MessageKey> = {
  all: 'adminNoticesAudienceAll',
  verified: 'adminNoticesAudienceVerified',
  unverified: 'adminNoticesAudienceUnverified',
  admins: 'adminNoticesAudienceAdmins',
};
const pad = (n: number) => String(n).padStart(2, '0');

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
    return g.getFullYear() + '-' + pad(g.getMonth() + 1) + '-' + pad(g.getDate());
  } catch {
    return null;
  }
}

function toJalaliInput(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const j = toJalali(new Date(ms));
  return j.jy + '/' + pad(j.jm) + '/' + pad(j.jd);
}

function todayJalali(): string {
  const j = toJalali(new Date());
  return j.jy + '/' + pad(j.jm) + '/' + pad(j.jd);
}

function noticeStatus(n: NoticeRow, now: number): { key: MessageKey; tone: 'ok' | 'warn' | 'bad' | undefined } {
  if (!n.active) return { key: 'adminNoticesPaused', tone: undefined };
  const start = Date.parse(n.startsAt);
  const end = n.endsAt ? Date.parse(n.endsAt) : null;
  if (Number.isFinite(start) && now < start) return { key: 'adminNoticesScheduled', tone: 'warn' };
  if (end !== null && Number.isFinite(end) && now > end) return { key: 'adminNoticesEnded', tone: undefined };
  return { key: 'adminNoticesLive', tone: 'ok' };
}

export default function NoticesPage() {
  const { t: tr, num, date, dateTime } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('config');
  const writable = canWrite('config');

  const res = useResource<NoticesPayload>(allowed ? '/admin/notices' : null);
  const data = res.data;

  const [editId, setEditId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [href, setHref] = useState('');
  const [tone, setTone] = useState<Tone>('info');
  const [audience, setAudience] = useState<Audience>('all');
  const [startInput, setStartInput] = useState(() => todayJalali());
  const [endInput, setEndInput] = useState('');
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  const previewHref = useMemo(() => (href.trim().startsWith('/') && !href.trim().startsWith('//') ? href.trim() : ''), [href]);

  function resetForm() {
    setEditId('');
    setTitle('');
    setBody('');
    setHref('');
    setTone('info');
    setAudience('all');
    setStartInput(todayJalali());
    setEndInput('');
    setActive(true);
  }

  function startEdit(n: NoticeRow) {
    setEditId(n.id);
    setTitle(n.title);
    setBody(n.body);
    setHref(n.href ?? '');
    setTone(n.tone);
    setAudience(n.audience);
    setStartInput(toJalaliInput(n.startsAt));
    setEndInput(n.endsAt ? toJalaliInput(n.endsAt) : '');
    setActive(n.active);
    setMsg(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!writable || busy) return;
    if (!title.trim()) {
      setMsg({ text: tr('adminNoticesInvalidTitle'), tone: 'error' });
      return;
    }
    if (!body.trim()) {
      setMsg({ text: tr('adminNoticesInvalidBody'), tone: 'error' });
      return;
    }
    const startDay = parseJalaliDay(startInput);
    const endDay = endInput.trim() ? parseJalaliDay(endInput) : null;
    if (!startDay || (endInput.trim() && !endDay) || (endDay && endDay < startDay)) {
      setMsg({ text: tr('adminNoticesInvalidDate'), tone: 'error' });
      return;
    }
    const payload = {
      title: title.trim(),
      body: body.trim(),
      href: href.trim() || null,
      tone,
      audience,
      startsAt: startDay + 'T00:00:00+03:30',
      endsAt: endDay ? endDay + 'T23:59:59+03:30' : null,
      active,
    };
    setBusy('save');
    setMsg(null);
    const out = editId
      ? await adminRequest('/admin/notices/' + editId, { method: 'PATCH', body: payload })
      : await adminRequest('/admin/notices', { method: 'POST', body: payload });
    setBusy('');
    if (out.ok) {
      setMsg({ text: tr(editId ? 'adminNoticesUpdated' : 'adminNoticesCreated'), tone: 'ok' });
      resetForm();
      res.retry();
    } else {
      setMsg({ text: out.error ?? tr(editId ? 'adminNoticesUpdateFailed' : 'adminNoticesCreateFailed'), tone: 'error' });
    }
  }

  async function toggleActive(n: NoticeRow) {
    if (busy) return;
    setBusy(n.id);
    setMsg(null);
    const out = await adminRequest('/admin/notices/' + n.id, { method: 'PATCH', body: { active: !n.active } });
    setBusy('');
    setMsg(out.ok
      ? { text: tr('adminNoticesUpdated'), tone: 'ok' }
      : { text: out.error ?? tr('adminNoticesUpdateFailed'), tone: 'error' });
    if (out.ok) res.retry();
  }

  async function removeNotice(n: NoticeRow) {
    if (busy) return;
    if (!(await confirm(tr('adminNoticesDeleteConfirm', { title: n.title })))) return;
    setBusy(n.id);
    setMsg(null);
    const out = await adminRequest('/admin/notices/' + n.id, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok
      ? { text: tr('adminNoticesDeleted'), tone: 'ok' }
      : { text: out.error ?? tr('adminNoticesDeleteFailed'), tone: 'error' });
    if (out.ok) {
      if (editId === n.id) resetForm();
      res.retry();
    }
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data && (
        <>
          <div style={statGrid}>
            {AUDIENCES.map((a) => (
              <div key={a} style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr(AUDIENCE_KEYS[a])}</div>
                <div style={statValue}>{num(data.audienceCounts[a])}</div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: 16, display: 'grid', gap: 16 }}>
            <AdminSection
              title={editId ? tr('adminNoticesEditTitle') : tr('adminNoticesNew')}
              actions={editId ? (
                <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={resetForm}>
                  {tr('adminNoticesCancel')}
                </button>
              ) : undefined}
            >
              <p style={{ ...muted, marginTop: 0 }}>{tr('adminNoticesDesc')}</p>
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
              {writable ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 18, alignItems: 'start' }}>
                  <form onSubmit={(e) => void submit(e)} style={{ display: 'grid', gap: 12 }}>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminNoticesFormTitle')}
                      <input
                        name="noticeTitle"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        maxLength={160}
                        required
                        style={{ ...input, minHeight: 44 }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminNoticesFormBody')}
                      <textarea
                        name="noticeBody"
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        rows={3}
                        maxLength={2000}
                        required
                        dir="auto"
                        style={{ ...input, width: '100%', minHeight: 84, resize: 'vertical', padding: '8px 10px' }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                      {tr('adminNoticesFormHref')}
                      <input
                        name="noticeHref"
                        value={href}
                        onChange={(e) => setHref(e.target.value)}
                        placeholder={tr('adminNoticesFormHrefPh')}
                        dir="ltr"
                        maxLength={500}
                        style={{ ...input, minHeight: 44, textAlign: 'start' }}
                      />
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                      <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                        {tr('adminNoticesFormTone')}
                        <select
                          name="noticeTone"
                          value={tone}
                          onChange={(e) => setTone(e.target.value as Tone)}
                          style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                        >
                          {TONES.map((t) => <option key={t} value={t}>{tr(TONE_KEYS[t])}</option>)}
                        </select>
                      </label>
                      <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                        {tr('adminNoticesFormAudience')}
                        <select
                          name="noticeAudience"
                          value={audience}
                          onChange={(e) => setAudience(e.target.value as Audience)}
                          style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                        >
                          {AUDIENCES.map((a) => <option key={a} value={a}>{tr(AUDIENCE_KEYS[a])}</option>)}
                        </select>
                      </label>
                      <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                        {tr('adminNoticesFormStart')}
                        <input
                          name="noticeStart"
                          value={startInput}
                          onChange={(e) => setStartInput(e.target.value)}
                          inputMode="numeric"
                          placeholder="1405/10/10"
                          dir="ltr"
                          required
                          style={{ ...input, minHeight: 44, textAlign: 'start' }}
                        />
                      </label>
                      <label style={{ display: 'grid', gap: 4, fontSize: 12.5, color: 'var(--muted)' }}>
                        {tr('adminNoticesFormEnd')}
                        <input
                          name="noticeEnd"
                          value={endInput}
                          onChange={(e) => setEndInput(e.target.value)}
                          inputMode="numeric"
                          placeholder="1405/10/20"
                          dir="ltr"
                          style={{ ...input, minHeight: 44, textAlign: 'start' }}
                        />
                      </label>
                    </div>
                    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, minHeight: 44 }}>
                      <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
                      {tr('adminNoticesFormActive')}
                    </label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="submit" style={{ ...btn, minHeight: 44 }} disabled={busy === 'save'}>
                        {busy === 'save' ? tr('adminNoticesSaving') : tr(editId ? 'adminNoticesSave' : 'adminNoticesCreate')}
                      </button>
                      {editId && (
                        <button type="button" style={{ ...btnGhost, minHeight: 44 }} onClick={resetForm}>
                          {tr('adminNoticesCancel')}
                        </button>
                      )}
                    </div>
                  </form>

                  <div style={{ display: 'grid', gap: 8 }}>
                    <b style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('adminNoticesPreview')}</b>
                    {!title.trim() && !body.trim() ? (
                      <p style={{ ...muted, margin: 0 }}>{tr('adminNoticesPreviewEmpty')}</p>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          gap: 10,
                          alignItems: 'flex-start',
                          border: '1px solid color-mix(in srgb, var(--accent) 38%, var(--border))',
                          borderRadius: 14,
                          padding: '12px 14px',
                          background: 'color-mix(in srgb, var(--accent) 6%, var(--card))',
                        }}
                      >
                        <span style={{ color: tone === 'warning' ? 'var(--warning)' : 'var(--accent-text)', flex: '0 0 auto' }}>
                          <IconBell size={18} />
                        </span>
                        <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                            <Badge tone={tone === 'warning' ? 'warn' : tone === 'success' ? 'ok' : undefined}>
                              {tr(TONE_KEYS[tone])}
                            </Badge>
                            <span style={{ ...muted, fontSize: 11.5 }}>{tr('adminNoticesPreviewBadge')}</span>
                          </div>
                          <b style={{ fontSize: 14, color: 'var(--fg)', overflowWrap: 'anywhere' }}>{title.trim() || '—'}</b>
                          {body.trim() && (
                            <span style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} dir="auto">
                              {body.trim()}
                            </span>
                          )}
                          {previewHref && (
                            <span style={{ fontSize: 12.5, color: 'var(--accent-text)' }} dir="ltr">{previewHref}</span>
                          )}
                        </div>
                      </div>
                    )}
                    <span style={{ ...muted, fontSize: 11.5 }}>
                      {tr(AUDIENCE_KEYS[audience])} · {tr('adminNoticesAudienceCount', { n: num(data.audienceCounts[audience]) })}
                    </span>
                  </div>
                </div>
              ) : (
                <p style={{ ...muted, margin: 0 }}>{tr('errForbidden')}</p>
              )}
            </AdminSection>

            <AdminSection
              title={tr('adminNoticesListTitle')}
              actions={(
                <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => res.retry()}>
                  {tr('adminErrorsRefresh')}
                </button>
              )}
            >
              {data.notices.length === 0 ? (
                <EmptyState title={tr('adminNoticesEmpty')} />
              ) : (
                <div className="adm-scroll-list">
                  <ul className="adm-ops-list">
                    {data.notices.map((n) => {
                      const st = noticeStatus(n, Date.now());
                      const isBusy = busy === n.id;
                      return (
                        <li key={n.id} className="adm-op-row">
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', minWidth: 0 }}>
                              <Badge tone={st.tone}>{tr(st.key)}</Badge>
                              <Badge tone={n.tone === 'warning' ? 'warn' : n.tone === 'success' ? 'ok' : undefined}>
                                {tr(TONE_KEYS[n.tone])}
                              </Badge>
                              <span style={{ color: 'var(--fg)', fontWeight: 700, overflowWrap: 'anywhere' }}>{n.title}</span>
                            </div>
                            <span style={muted}>{tr('adminNoticesAudienceCount', { n: num(n.audienceCount) })}</span>
                          </div>
                          <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} dir="auto">
                            {n.body}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                            <span style={muted}>
                              {tr(AUDIENCE_KEYS[n.audience])} · {tr('adminNoticesWindow')}: {date(n.startsAt)} — {n.endsAt ? date(n.endsAt) : tr('adminNoticesNoEnd')}
                            </span>
                            {writable && (
                              <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                <button
                                  type="button"
                                  className="adm-btn"
                                  data-size="sm"
                                  data-variant="ghost"
                                  disabled={isBusy}
                                  onClick={() => startEdit(n)}
                                >
                                  {tr('adminNoticesEdit')}
                                </button>
                                <button
                                  type="button"
                                  className="adm-btn"
                                  data-size="sm"
                                  data-variant="ghost"
                                  disabled={isBusy}
                                  onClick={() => void toggleActive(n)}
                                >
                                  {tr(n.active ? 'adminNoticesToggleOff' : 'adminNoticesToggleOn')}
                                </button>
                                <button
                                  type="button"
                                  className="adm-btn"
                                  data-size="sm"
                                  data-variant="ghost"
                                  disabled={isBusy}
                                  onClick={() => void removeNotice(n)}
                                  style={{ color: 'var(--danger-fg)' }}
                                >
                                  {tr('adminNoticesDelete')}
                                </button>
                              </span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              <p style={{ ...muted, marginBottom: 0 }}>{tr('adminAssistantGenerated', { time: dateTime(data.generatedAt) })}</p>
            </AdminSection>
          </div>
        </>
      )}
    </AdminGate>
  );
}
