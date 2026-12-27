'use client';

/**
 * /admin/campaigns — one screen for group messages on every channel:
 * SMS and Telegram through /admin/broadcasts (broadcast-admin.ts), email
 * through the existing /admin/mail/campaigns endpoints (mail-admin.ts).
 *
 * Every campaign starts as a draft; sending is an explicit second step, shows
 * a recipient count in the confirmation, and can be cancelled mid-flight.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import {
  AdminGate, AdminLoading, AdminSection, Badge,
  btn, btnGhost, input, muted, srOnly, statCard, statGrid, statValue, table, td, th,
} from '../admin-ui';

type Tab = 'sms' | 'email' | 'telegram' | 'bale';
type Tone = 'ok' | 'warn' | 'bad';

const TABS: Array<{ id: Tab; key: 'campaignsTabSms' | 'campaignsTabEmail' | 'campaignsTabTelegram' | 'campaignsTabBale' }> = [
  { id: 'sms', key: 'campaignsTabSms' },
  { id: 'email', key: 'campaignsTabEmail' },
  { id: 'telegram', key: 'campaignsTabTelegram' },
  { id: 'bale', key: 'campaignsTabBale' },
];

const BROADCAST_AUDIENCES: Record<Tab, Array<{ value: string; key: 'campaignsAudienceVerifiedPhone' | 'campaignsAudienceAllPhone' | 'campaignsAudienceTelegram' | 'campaignsAudienceBale' }>> = {
  sms: [
    { value: 'verified_phone', key: 'campaignsAudienceVerifiedPhone' },
    { value: 'all_phone', key: 'campaignsAudienceAllPhone' },
  ],
  telegram: [{ value: 'telegram_linked', key: 'campaignsAudienceTelegram' }],
  bale: [{ value: 'bale_linked', key: 'campaignsAudienceBale' }],
  email: [],
};

const EMAIL_AUDIENCES: Array<{ value: string; key: 'campaignsAudienceVerified' | 'campaignsAudienceAllEmail' | 'campaignsAudienceUnverified' | 'campaignsAudienceActive30' }> = [
  { value: 'verified', key: 'campaignsAudienceVerified' },
  { value: 'all', key: 'campaignsAudienceAllEmail' },
  { value: 'unverified', key: 'campaignsAudienceUnverified' },
  { value: 'active30', key: 'campaignsAudienceActive30' },
];

const AUDIENCE_KEYS: Record<string, 'campaignsAudienceVerifiedPhone' | 'campaignsAudienceAllPhone' | 'campaignsAudienceTelegram' | 'campaignsAudienceBale' | 'campaignsAudienceVerified' | 'campaignsAudienceAllEmail' | 'campaignsAudienceUnverified' | 'campaignsAudienceActive30'> = {
  verified_phone: 'campaignsAudienceVerifiedPhone',
  all_phone: 'campaignsAudienceAllPhone',
  telegram_linked: 'campaignsAudienceTelegram',
  bale_linked: 'campaignsAudienceBale',
  verified: 'campaignsAudienceVerified',
  all: 'campaignsAudienceAllEmail',
  unverified: 'campaignsAudienceUnverified',
  active30: 'campaignsAudienceActive30',
};

const STATUS_KEYS: Record<string, {
  key: 'campaignsStatusDraft' | 'campaignsStatusScheduled' | 'campaignsStatusActive' | 'campaignsStatusSending' | 'campaignsStatusSent' | 'campaignsStatusCancelled';
  tone?: Tone;
}> = {
  draft: { key: 'campaignsStatusDraft' },
  scheduled: { key: 'campaignsStatusScheduled', tone: 'warn' },
  active: { key: 'campaignsStatusActive', tone: 'warn' },
  sending: { key: 'campaignsStatusSending', tone: 'warn' },
  sent: { key: 'campaignsStatusSent', tone: 'ok' },
  cancelled: { key: 'campaignsStatusCancelled', tone: 'bad' },
};

/** datetime-local is read as Tehran wall clock (UTC+03:30, no DST since 2022). */
function tehranInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const d = new Date((value.length === 16 ? value + ':00' : value) + '+03:30');
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function firstAudience(tab: Tab): string {
  return tab === 'email' ? 'verified' : BROADCAST_AUDIENCES[tab][0].value;
}

interface BroadcastOverview {
  sms: { configured: boolean; bulkReady: boolean; fromNumber: string | null; verifiedPhones: number; allPhones: number; optOuts: number };
  telegram: { configured: boolean; linkedChats: number };
  bale: { configured: boolean; linkedChats: number };
  campaigns: { total: number; byChannel: Record<string, Record<string, number>> };
}

interface MailOverview {
  mailbox: { address: string; total: number; unseen: number; configured: boolean; error: string | null };
  audience: { users: number; verified: number; unverified: number; optOut: number };
  campaigns: { total: number; byStatus: Record<string, number> };
}

interface CampaignRow {
  id: string;
  channel?: string;
  name: string;
  subject?: string;
  audience: string;
  status: string;
  totalCount: number;
  sentCount: number;
  failCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface CampaignDetail {
  campaign: CampaignRow & { body?: string; bodyHtml?: string };
  recipients: {
    sent: number;
    skipped?: number;
    opens?: number;
    clicks?: number;
    ab?: Array<{ variant: string; total: number; opened: number; clicked: number }>;
    failedSample: Array<{ target?: string | null; email?: string | null; name?: string | null; error?: string | null; createdAt: string }>;
  };
}

interface AudiencePreview {
  count: number;
  sample: Array<{ name: string | null; target?: string; email?: string }>;
}

interface OptOut {
  phone: string;
  reason: string | null;
  createdAt: string;
}

export default function CampaignsPage() {
  const { t: tr, num, date } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('config');
  const writable = canWrite('config');

  const [tab, setTab] = useState<Tab>('sms');
  const [selectedId, setSelectedId] = useState('');
  const [feedback, setFeedback] = useState('');
  const [feedbackBad, setFeedbackBad] = useState(false);
  const [busy, setBusy] = useState('');

  // Create-draft form
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [audience, setAudience] = useState(firstAudience('sms'));
  // Email extras: A/B subject, scheduling and the welcome drip.
  const [subjectB, setSubjectB] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [kind, setKind] = useState<'broadcast' | 'welcome'>('broadcast');
  const [delayDays, setDelayDays] = useState('0');

  // Test + opt-outs
  const [testTarget, setTestTarget] = useState('');
  const [optPhone, setOptPhone] = useState('');
  const [optReason, setOptReason] = useState('');

  const overview = useResource<BroadcastOverview>(allowed ? '/admin/broadcasts/overview' : null);
  const mailOverview = useResource<MailOverview>(allowed && tab === 'email' ? '/admin/mail/overview' : null);
  const optOuts = useResource<{ optOuts: OptOut[] }>(allowed && tab === 'sms' ? '/admin/broadcasts/sms/opt-outs' : null);
  const audiencePreview = useResource<AudiencePreview>(
    allowed
      ? tab === 'email'
        ? `/admin/mail/audience?audience=${encodeURIComponent(audience)}`
        : `/admin/broadcasts/audience?channel=${tab}&audience=${encodeURIComponent(audience)}`
      : null,
  );
  const campaigns = useResource<{ campaigns: CampaignRow[] }>(
    allowed ? (tab === 'email' ? '/admin/mail/campaigns' : `/admin/broadcasts?channel=${tab}`) : null,
  );
  const detail = useResource<CampaignDetail>(
    allowed && selectedId
      ? tab === 'email'
        ? `/admin/mail/campaigns/${selectedId}`
        : `/admin/broadcasts/${selectedId}`
      : null,
  );

  // Default the audience whenever the channel changes.
  useEffect(() => {
    setAudience(firstAudience(tab));
    setSelectedId('');
    setFeedback('');
    setTestTarget('');
  }, [tab]);

  // While a campaign is sending/scheduled, keep its counters live.
  const detailStatus = detail.data?.campaign.status;
  const live = detailStatus === 'sending' || detailStatus === 'scheduled';
  const retryDetail = detail.retry;
  const retryList = campaigns.retry;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      retryDetail();
      retryList();
    }, 5000);
    return () => clearInterval(timer);
  }, [live, retryDetail, retryList]);

  function say(text: string, bad = false) {
    setFeedback(text);
    setFeedbackBad(bad);
  }

  function refreshAll() {
    campaigns.retry();
    detail.retry();
    overview.retry();
    if (tab === 'email') mailOverview.retry();
    if (tab === 'sms') optOuts.retry();
  }

  async function createCampaign() {
    if (busy) return;
    setBusy('create');
    say('');
    const out = tab === 'email'
      ? await adminRequest<{ campaign?: { id: string } }>('/admin/mail/campaigns', {
          method: 'POST',
          body: {
            name,
            subject,
            bodyHtml,
            audience,
            kind,
            delayDays: kind === 'welcome' ? Number(delayDays) || 0 : 0,
            scheduledAt: kind === 'broadcast' ? tehranInputToIso(scheduledAt) : undefined,
            subjectB: subjectB.trim() || undefined,
          },
        })
      : await adminRequest<{ campaign?: { id: string } }>('/admin/broadcasts', {
          method: 'POST',
          body: { channel: tab, name, body, audience },
        });
    setBusy('');
    if (!out.ok) {
      say(out.error ?? tr('error'), true);
      return;
    }
    say(tr('campaignsCreated'));
    setName('');
    setBody('');
    setSubject('');
    setBodyHtml('');
    setSubjectB('');
    setScheduledAt('');
    setKind('broadcast');
    setDelayDays('0');
    refreshAll();
  }

  async function action(kind: 'test' | 'start' | 'cancel' | 'delete') {
    if (!selectedId || busy) return;
    const c = detail.data?.campaign;
    if (!c) return;
    if (kind === 'delete') {
      if (!(await confirm(tr('campaignsDeleteConfirm', { name: c.name })))) return;
    } else if (kind === 'cancel') {
      if (!(await confirm(tr('campaignsCancelConfirm', { name: c.name })))) return;
    } else if (kind === 'start') {
      const previewPath = tab === 'email'
        ? `/admin/mail/audience?audience=${encodeURIComponent(c.audience)}`
        : `/admin/broadcasts/audience?channel=${tab}&audience=${encodeURIComponent(c.audience)}`;
      const preview = await adminRequest<{ count?: number }>(previewPath);
      // Never send blind: if the audience count failed, stop and show why.
      if (!preview.ok) {
        say(preview.error ?? tr('campaignsPreviewFailed'), true);
        return;
      }
      const count = preview.data?.count ?? 0;
      if (count === 0) {
        say(tr('campaignsNoAudience'), true);
        return;
      }
      if (!(await confirm(tr('campaignsStartConfirm', { name: c.name, n: num(count) })))) return;
    }

    setBusy(kind);
    say('');
    let path: string;
    let payload: Record<string, unknown> | undefined;
    if (tab === 'email') {
      path = `/admin/mail/campaigns/${selectedId}${kind === 'delete' ? '' : `/${kind}`}`;
      payload = kind === 'test' ? { to: testTarget.trim() } : undefined;
    } else {
      path = `/admin/broadcasts/${selectedId}${kind === 'delete' ? '' : `/${kind}`}`;
      payload = kind === 'test'
        ? tab === 'sms'
          ? (testTarget.trim() ? { to: testTarget.trim() } : {})
          : (testTarget.trim() ? { chatId: testTarget.trim() } : {})
        : undefined;
    }
    const out = await adminRequest(path, {
      method: kind === 'delete' ? 'DELETE' : 'POST',
      body: payload,
    });
    setBusy('');
    if (!out.ok) {
      say(out.error ?? tr('error'), true);
      return;
    }
    if (kind === 'test') say(tr('campaignsTestOk'));
    if (kind === 'delete') {
      setSelectedId('');
      campaigns.retry();
      overview.retry();
      if (tab === 'email') mailOverview.retry();
      return;
    }
    refreshAll();
  }

  async function addOptOut() {
    if (busy || !optPhone.trim()) return;
    setBusy('optout-add');
    say('');
    const out = await adminRequest('/admin/broadcasts/sms/opt-outs', {
      method: 'POST',
      body: { phone: optPhone.trim(), reason: optReason.trim() },
    });
    setBusy('');
    if (!out.ok) {
      say(out.error ?? tr('error'), true);
      return;
    }
    say(tr('campaignsOptoutAdded'));
    setOptPhone('');
    setOptReason('');
    optOuts.retry();
    overview.retry();
  }

  async function removeOptOut(phone: string) {
    if (busy) return;
    if (!(await confirm(tr('campaignsOptoutRemoveConfirm', { phone })))) return;
    setBusy(`optout-${phone}`);
    say('');
    const out = await adminRequest(`/admin/broadcasts/sms/opt-outs/${encodeURIComponent(phone)}`, { method: 'DELETE' });
    setBusy('');
    if (!out.ok) {
      say(out.error ?? tr('error'), true);
      return;
    }
    say(tr('campaignsOptoutRemoved'));
    optOuts.retry();
    overview.retry();
  }

  const ov = overview.data;
  const smsReady = Boolean(ov?.sms.bulkReady);
  const tgReady = Boolean(ov?.telegram.configured);
  const channelLabel = tab === 'sms' ? tr('campaignsTabSms') : tab === 'telegram' ? tr('campaignsTabTelegram') : tab === 'bale' ? tr('campaignsTabBale') : tr('campaignsTabEmail');
  const campaignsData = campaigns.data?.campaigns ?? [];
  const d = detail.data;
  const failed = d?.recipients.failedSample ?? [];

  return (
    <AdminGate allow={allowed}>
      <div className="adm-inline" style={{ marginBottom: 16 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            style={tab === t.id ? btn : btnGhost}
            aria-pressed={tab === t.id}
          >
            {tr(t.key)}
          </button>
        ))}
        <button type="button" style={{ ...btnGhost, marginInlineStart: 'auto' }} onClick={refreshAll}>
          {tr('campaignsRefresh')}
        </button>
      </div>

      <AdminLoading status={overview.status} hasData={overview.data !== null} />
      <ResourceMessage status={overview.status} error={overview.error} retry={overview.retry} />

      {feedback && (
        <p role={feedbackBad ? 'alert' : 'status'} style={{ ...muted, color: feedbackBad ? 'var(--danger-fg)' : 'var(--accent-text)', marginBottom: 12 }}>
          {feedback}
        </p>
      )}

      {ov && tab === 'sms' && (
        <div style={{ ...statGrid, marginBottom: 16 }}>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsSmsReady')}</div>
            <div style={{ marginTop: 6 }}>
              <Badge tone={smsReady ? 'ok' : 'warn'}>
                {smsReady ? tr('campaignsSmsReady') : tr('campaignsSmsNotReady')}
              </Badge>
            </div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsVerifiedPhones')}</div>
            <div style={statValue}>{num(ov.sms.verifiedPhones)}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsAllPhones')}</div>
            <div style={statValue}>{num(ov.sms.allPhones)}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsOptOuts')}</div>
            <div style={statValue}>{num(ov.sms.optOuts)}</div>
          </div>
        </div>
      )}

      {ov && tab === 'telegram' && (
        <div style={{ ...statGrid, marginBottom: 16 }}>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsTelegramReady')}</div>
            <div style={{ marginTop: 6 }}>
              <Badge tone={tgReady ? 'ok' : 'warn'}>
                {tgReady ? tr('campaignsTelegramReady') : tr('campaignsTelegramNotReady')}
              </Badge>
            </div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsTelegramChats')}</div>
            <div style={statValue}>{num(ov.telegram.linkedChats)}</div>
          </div>
        </div>
      )}

      {ov && tab === 'bale' && (
        <div style={{ ...statGrid, marginBottom: 16 }}>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsBaleBotStatus')}</div>
            <div style={{ marginTop: 6 }}>
              <Badge tone={ov.bale.configured ? 'ok' : 'warn'}>{ov.bale.configured ? tr('campaignsBaleReady') : tr('campaignsBaleNotReady')}</Badge>
            </div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsBaleUsers')}</div>
            <div style={statValue}>{num(ov.bale.linkedChats)}</div>
          </div>
        </div>
      )}

      {tab === 'email' && (
        <>
          <AdminLoading status={mailOverview.status} hasData={mailOverview.data !== null} />
          <ResourceMessage status={mailOverview.status} error={mailOverview.error} retry={mailOverview.retry} />
        </>
      )}
      {tab === 'email' && mailOverview.data && (
        <div style={{ ...statGrid, marginBottom: 16 }}>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsEmailConfigured')}</div>
            <div style={statValue}>{num(mailOverview.data.audience.users)}</div>
            <div style={muted}>{num(mailOverview.data.audience.verified)} / {tr('campaignsAudienceVerified')}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsOptOuts')}</div>
            <div style={statValue}>{num(mailOverview.data.audience.optOut)}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('campaignsTitle')}</div>
            <div style={statValue}>{num(mailOverview.data.campaigns.total)}</div>
          </div>
        </div>
      )}

      <AdminSection
        title={tr('campaignsTitle')}
        actions={
          tab === 'email' ? (
            <Link href="/admin/mail" className="adm-btn" data-size="sm" data-variant="ghost" style={{ textDecoration: 'none' }}>
              {tr('campaignsMailLink')}
            </Link>
          ) : undefined
        }
      >
        <div style={{ display: 'grid', gap: 10, maxWidth: 760 }}>
          <div className="adm-form-row">
            <label className="adm-field">
              <span style={muted}>{tr('campaignsName')}</span>
              <input name="campaignName" style={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={!writable} />
            </label>
            <label className="adm-field">
              <span style={muted}>{tr('campaignsAudience')}</span>
              <select name="campaignAudience" style={input} value={audience} onChange={(e) => setAudience(e.target.value)} disabled={!writable}>
                {(tab === 'email' ? EMAIL_AUDIENCES : BROADCAST_AUDIENCES[tab]).map((a) => (
                  <option key={a.value} value={a.value}>{tr(a.key)}</option>
                ))}
              </select>
            </label>
          </div>

          {tab === 'email' && (
            <label className="adm-field">
              <span style={muted}>{tr('campaignsSubject')}</span>
              <input name="campaignSubject" style={input} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} disabled={!writable} />
            </label>
          )}

          {tab === 'email' ? (
            <label className="adm-field">
              <span style={muted}>{tr('campaignsBodyHtml')}</span>
              <textarea
                name="campaignBodyHtml"
                dir="ltr"
                style={{ ...input, minHeight: 170, fontFamily: 'monospace', fontSize: 12.5 }}
                value={bodyHtml}
                onChange={(e) => setBodyHtml(e.target.value)}
                disabled={!writable}
              />
            </label>
          ) : (
            <label className="adm-field">
              <span style={muted}>{tr('campaignsBody')}</span>
              <textarea
                name="campaignBody"
                style={{ ...input, minHeight: 130, fontFamily: 'inherit', lineHeight: 1.9 }}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={2000}
                disabled={!writable}
              />
              <span style={muted}>
                {tab === 'sms' ? tr('campaignsBodyHintSms') : tr('campaignsBodyHintTelegram')}
              </span>
            </label>
          )}

          {tab === 'email' && (
            <>
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('campaignsKind')}</span>
                  <select name="campaignKind" style={input} value={kind} onChange={(e) => setKind(e.target.value === 'welcome' ? 'welcome' : 'broadcast')} disabled={!writable}>
                    <option value="broadcast">{tr('campaignsKindBroadcast')}</option>
                    <option value="welcome">{tr('campaignsKindWelcome')}</option>
                  </select>
                </label>
                {kind === 'welcome' ? (
                  <label className="adm-field">
                    <span style={muted}>{tr('campaignsDelayDays')}</span>
                    <input name="campaignDelayDays" dir="ltr" type="number" min={0} max={365} style={input} value={delayDays} onChange={(e) => setDelayDays(e.target.value)} disabled={!writable} />
                  </label>
                ) : (
                  <label className="adm-field">
                    <span style={muted}>{tr('campaignsScheduleAt')}</span>
                    <input name="campaignScheduledAt" dir="ltr" type="datetime-local" style={input} value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} disabled={!writable} aria-describedby="campaign-schedule-hint" />
                    <span id="campaign-schedule-hint" style={{ ...muted, fontSize: 12 }}>{tr('campaignsScheduleTehranHint')}</span>
                  </label>
                )}
              </div>
              <label className="adm-field">
                <span style={muted}>{tr('campaignsSubjectB')}</span>
                <input name="campaignSubjectB" style={input} value={subjectB} onChange={(e) => setSubjectB(e.target.value)} maxLength={300} disabled={!writable} />
              </label>
            </>
          )}

          <div className="adm-inline">
            <span style={muted}>
              {audiencePreview.status === 'loading'
                ? tr('campaignsLoadingAudience')
                : audiencePreview.data
                  ? tr('campaignsAudienceCount', { n: num(audiencePreview.data.count) })
                  : ''}
            </span>
            {audiencePreview.data && audiencePreview.data.count === 0 && (
              <span style={{ ...muted, color: 'var(--warning)' }}>{tr('campaignsNoAudience')}</span>
            )}
            {writable && (
              <button
                type="button"
                style={btn}
                disabled={busy === 'create' || !name.trim() || (tab === 'email' ? (!subject.trim() || !bodyHtml.trim()) : !body.trim())}
                onClick={() => void createCampaign()}
              >
                {tr('campaignsCreate')}
              </button>
            )}
          </div>
          {audiencePreview.status !== 'ok' && audiencePreview.status !== 'loading' && audiencePreview.status !== 'idle' && (
            <ResourceMessage status={audiencePreview.status} error={audiencePreview.error} retry={audiencePreview.retry} />
          )}
        </div>
      </AdminSection>

      <AdminSection title={`${channelLabel} · ${tr('campaignsTitle')}`}>
        <ResourceMessage status={campaigns.status} error={campaigns.error} retry={campaigns.retry} />
        {campaigns.data && campaignsData.length === 0 && <p style={muted}>{tr('campaignsEmpty')}</p>}
        {campaignsData.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={table}>
              <caption style={srOnly}>{tr('campaignsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={th}>{tr('campaignsName')}</th>
                  {tab === 'email' && <th scope="col" style={th}>{tr('campaignsSubject')}</th>}
                  <th scope="col" style={th}>{tr('campaignsAudience')}</th>
                  <th scope="col" style={th}>{tr('colStatus')}</th>
                  <th scope="col" style={th}>{tr('campaignsColSent')}</th>
                  <th scope="col" style={th}>{tr('campaignsColDate')}</th>
                  <th scope="col" style={th} />
                </tr>
              </thead>
              <tbody>
                {campaignsData.map((c) => {
                  const st = STATUS_KEYS[c.status];
                  return (
                    <tr key={c.id}>
                      <td style={td}>{c.name}</td>
                      {tab === 'email' && <td style={td}>{c.subject}</td>}
                      <td style={td}>{AUDIENCE_KEYS[c.audience] ? tr(AUDIENCE_KEYS[c.audience]) : c.audience}</td>
                      <td style={td}>
                        <Badge tone={st?.tone}>{st ? tr(st.key) : c.status}</Badge>
                      </td>
                      <td style={td}>
                        {tr('campaignsSentOf', { sent: num(c.sentCount), total: num(c.totalCount) })}
                        {c.failCount > 0 ? ` · ${tr('campaignsFailed')}: ${num(c.failCount)}` : ''}
                      </td>
                      <td style={td} dir="ltr">{date(c.createdAt)}</td>
                      <td style={td}>
                        <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => { setSelectedId(c.id); setFeedback(''); setTestTarget(''); }}>
                          {tr('campaignsSelect')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {selectedId && (
          <div style={{ marginTop: 16, border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
            <ResourceMessage status={detail.status} error={detail.error} retry={detail.retry} />
            {d && (
              <>
                <div className="adm-inline" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <h3 style={{ fontSize: 15, margin: 0 }}>{d.campaign.name}</h3>
                  <Badge tone={STATUS_KEYS[d.campaign.status]?.tone}>
                    {STATUS_KEYS[d.campaign.status] ? tr(STATUS_KEYS[d.campaign.status].key) : d.campaign.status}
                  </Badge>
                </div>
                <p style={muted}>
                  {tr('campaignsSentOf', { sent: num(d.recipients.sent), total: num(d.campaign.totalCount) })}
                  {' · '}
                  {tr('campaignsFailed')}: {num(d.campaign.failCount)}
                  {typeof d.recipients.skipped === 'number' ? ` · ${tr('campaignsSkipped')}: ${num(d.recipients.skipped)}` : ''}
                  {typeof d.recipients.opens === 'number' ? ` · ${tr('campaignsOpened')}: ${num(d.recipients.opens)}` : ''}
                  {typeof d.recipients.clicks === 'number' ? ` · ${tr('campaignsClicked')}: ${num(d.recipients.clicks)}` : ''}
                </p>
                {d.recipients.ab && d.recipients.ab.some((v) => v.total > 0) && (
                  <p style={muted}>
                    {tr('campaignsAbTitle')} · {tr('campaignsAbVersionA')}: {tr('campaignsAbOpened', { n: num(d.recipients.ab[0]?.opened ?? 0), total: num(d.recipients.ab[0]?.total ?? 0) })}
                    {' · '}
                    {tr('campaignsAbVersionB')}: {tr('campaignsAbOpened', { n: num(d.recipients.ab[1]?.opened ?? 0), total: num(d.recipients.ab[1]?.total ?? 0) })}
                  </p>
                )}
                {d.campaign.body && (
                  <p style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.9, margin: '10px 0', padding: 12, border: '1px solid var(--border)', borderRadius: 10 }}>
                    {d.campaign.body}
                  </p>
                )}

                {writable && (
                  <>
                    <div className="adm-inline" style={{ margin: '10px 0' }}>
                      <label className="adm-field" style={{ flex: '1 1 220px' }}>
                        <span style={muted}>{tr('campaignsTestTarget')}</span>
                        <input
                          name="campaignTestTarget"
                          dir="ltr"
                          style={input}
                          value={testTarget}
                          onChange={(e) => setTestTarget(e.target.value)}
                          placeholder={tab === 'email' ? tr('campaignsTestPhEmail') : tab === 'sms' ? tr('campaignsTestPhSms') : tr('campaignsTestPhChat')}
                        />
                      </label>
                    </div>
                    <p style={{ ...muted, marginTop: 0 }}>{tr('campaignsTestTargetHint')}</p>
                    <div className="adm-inline" style={{ margin: '10px 0' }}>
                      <button type="button" style={btnGhost} disabled={Boolean(busy)} onClick={() => void action('test')}>
                        {busy === 'test' ? '…' : tr('campaignsTest')}
                      </button>
                      {(d.campaign.status === 'draft' || d.campaign.status === 'cancelled') && (
                        <button type="button" style={btn} disabled={Boolean(busy)} onClick={() => void action('start')}>
                          {busy === 'start' ? '…' : tr('campaignsStart')}
                        </button>
                      )}
                      {(d.campaign.status === 'sending' || d.campaign.status === 'scheduled' || d.campaign.status === 'active') && (
                        <button type="button" style={btnGhost} disabled={Boolean(busy)} onClick={() => void action('cancel')}>
                          {tr('campaignsCancel')}
                        </button>
                      )}
                      {d.campaign.status !== 'sending' && d.campaign.status !== 'scheduled' && (
                        <button type="button" className="adm-btn" data-size="sm" data-variant="danger" disabled={Boolean(busy)} onClick={() => void action('delete')}>
                          {tr('campaignsDelete')}
                        </button>
                      )}
                    </div>
                  </>
                )}

                {failed.length > 0 && (
                  <div>
                    <h4 style={{ ...muted, marginBottom: 4 }}>{tr('campaignsRecentErrors')}</h4>
                    {failed.map((f, i) => (
                      <div key={i} dir="ltr" style={{ ...muted, textAlign: 'left' }}>
                        {f.target || f.email || ''}: {f.error ?? ''} · {date(f.createdAt)}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </AdminSection>

      {tab === 'sms' && (
        <AdminSection title={tr('campaignsOptoutsTitle')}>
          <ResourceMessage status={optOuts.status} error={optOuts.error} retry={optOuts.retry} />
          {writable && (
            <div className="adm-form-row" style={{ marginBottom: 12 }}>
              <label className="adm-field">
                <span style={muted}>{tr('campaignsOptoutPhone')}</span>
                <input name="optOutPhone" dir="ltr" style={input} value={optPhone} onChange={(e) => setOptPhone(e.target.value)} placeholder={tr('campaignsTestPhSms')} />
              </label>
              <label className="adm-field">
                <span style={muted}>{tr('campaignsOptoutReason')}</span>
                <input name="optOutReason" style={input} value={optReason} onChange={(e) => setOptReason(e.target.value)} maxLength={200} />
              </label>
              <button
                type="button"
                style={{ ...btn, alignSelf: 'end' }}
                disabled={busy === 'optout-add' || !optPhone.trim()}
                onClick={() => void addOptOut()}
              >
                {tr('campaignsOptoutAdd')}
              </button>
            </div>
          )}
          {optOuts.data && optOuts.data.optOuts.length === 0 && <p style={muted}>{tr('campaignsOptoutsEmpty')}</p>}
          {optOuts.data && optOuts.data.optOuts.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={table}>
                <caption style={srOnly}>{tr('campaignsOptoutsTitle')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={th}>{tr('campaignsOptoutPhone')}</th>
                    <th scope="col" style={th}>{tr('campaignsOptoutReason')}</th>
                    <th scope="col" style={th}>{tr('campaignsColDate')}</th>
                    <th scope="col" style={th} />
                  </tr>
                </thead>
                <tbody>
                  {optOuts.data.optOuts.map((o) => (
                    <tr key={o.phone}>
                      <td style={td} dir="ltr">{o.phone}</td>
                      <td style={td}>{o.reason ?? tr('dash')}</td>
                      <td style={td} dir="ltr">{date(o.createdAt)}</td>
                      <td style={td}>
                        {writable && (
                          <button
                            type="button"
                            className="adm-btn"
                            data-size="sm"
                            data-variant="ghost"
                            disabled={busy === `optout-${o.phone}`}
                            onClick={() => void removeOptOut(o.phone)}
                          >
                            {tr('campaignsOptoutRemove')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdminSection>
      )}
      {dialog}
    </AdminGate>
  );
}
