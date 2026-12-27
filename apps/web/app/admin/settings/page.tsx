'use client';

/**
 * /admin/settings - the one screen where the *product* is configured, not the
 * catalogue.
 *
 * The panel already had the endpoints (branding, mobile-app, announcement,
 * media-routing) but they were scattered: branding had its own page, the app
 * version and the announcement were only editable by hand against the API. This
 * screen gathers the settings that change what the site and the app *are* -
 * their name, colours, store/update behaviour, the banner, and where audio is
 * fetched from - and links out to the screens that own the rest.
 *
 * Permission model is unchanged: everything here is gated by `config:read` /
 * `config:write`, and hiding a control is presentation only - the API enforces.
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { IconRefresh, IconSave } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, Kpi, btn, btnGhost, input, muted, row } from '../admin-ui';
import { MaintenanceCacheSections } from './OpsSections';

interface SiteBranding {
  brandName: string;
  tagline: string;
  heroTitle: string;
  heroSubtitle: string;
  accentColor: string;
  secondaryColor: string;
  footerText: string;
}

interface MobileApp {
  versionCode: number;
  versionName: string;
  minSupportedVersionCode?: number;
  downloadUrl: string;
  releaseNotes: string;
  channel?: 'stable' | 'beta';
  forceUpdate?: boolean;
  updateMessage?: string;
}

/** What GET /api/v1/app/version actually serves to phones right now. */
interface LiveAppVersion {
  ok: boolean;
  android: {
    versionCode: number;
    versionName: string;
    minSupportedVersionCode: number;
    channel?: 'stable' | 'beta';
    forceUpdate?: boolean;
    updateMessage?: string;
    publishedAt?: string | null;
  };
}

interface Announcement {
  text: string;
  level: 'info' | 'warning';
}

interface MediaRouting {
  hosts?: string[];
  mode?: 'proxy' | 'direct';
}

interface ConfigPayload {
  branding?: SiteBranding;
  mobileApp?: MobileApp | null;
  announcement?: Announcement | null;
  mediaRouting?: MediaRouting;
  streamCdnUrl?: string | null;
}

const field: React.CSSProperties = { display: 'grid', gap: 5 };
const label: React.CSSProperties = {
  fontSize: 12.5,
  fontWeight: 700,
  // A form label is not a caption: at this weight the muted token falls under
  // 4.5:1 on the dark panel, so it uses the foreground at 80%.
  color: 'color-mix(in srgb, var(--fg) 82%, transparent)',
};
/** Inputs need a visible edge; the shared token is intentionally borderless. */
const inputBox: React.CSSProperties = {
  ...input,
  // The shared token is borderless on purpose (it is used inside dense tables);
  // a settings form needs an edge you can see, in both themes.
  border: '1px solid color-mix(in srgb, var(--fg) 22%, transparent)',
  background: 'color-mix(in srgb, var(--fg) 6%, transparent)',
  borderRadius: 10,
  padding: '9px 11px',
};

export default function AdminSettingsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');

  const brandingRes = useResource<{ branding?: SiteBranding }>(allowed ? '/admin/branding' : null);
  const appRes = useResource<{ mobileApp?: MobileApp | null }>(allowed ? '/admin/config/mobile-app' : null);
  const liveRes = useResource<LiveAppVersion>(allowed ? '/app/version' : null);
  const cfgRes = useResource<ConfigPayload>(allowed ? '/config' : null);

  const [branding, setBranding] = useState<SiteBranding | null>(null);
  const [app, setApp] = useState<MobileApp | null>(null);
  const [announcement, setAnnouncement] = useState<Announcement>({ text: '', level: 'info' });
  const [hosts, setHosts] = useState('');
  const [mode, setMode] = useState<'proxy' | 'direct'>('proxy');
  const [busy, setBusy] = useState<string | null>(null);
  const configReady = cfgRes.status === 'ok' && cfgRes.data !== null;
  // Hydrate a form from a fresh response only while it is clean: a reload or
  // another admin's save must not overwrite what this admin is currently typing.
  const dirtyRef = useRef({ branding: false, app: false, announcement: false, routing: false });

  // Sync whenever a fresh response arrives - including the «بازخوانی» reload -
  // so the form reflects the server instead of freezing the first payload.
  useEffect(() => {
    if (brandingRes.data?.branding && !dirtyRef.current.branding) setBranding(brandingRes.data.branding);
  }, [brandingRes.data]);

  useEffect(() => {
    const res = appRes.data;
    if (res && !dirtyRef.current.app) {
      // A fresh install has no row yet: the fields still need a sensible start,
      // so it seeds from what is actually published rather than from zero.
      const seed: MobileApp = {
        versionCode: 1,
        versionName: '1.0.0',
        minSupportedVersionCode: 1,
        downloadUrl: 'https://kanzhe.ir/downloads/kanzhe-mobile.apk',
        releaseNotes: '',
        channel: 'stable',
        forceUpdate: false,
        updateMessage: '',
      };
      setApp(res.mobileApp ? { ...seed, ...res.mobileApp } : seed);
    }
  }, [appRes.data]);

  useEffect(() => {
    const cfg = cfgRes.data;
    if (!cfg) return;
    if (!dirtyRef.current.announcement) setAnnouncement(cfg.announcement ?? { text: '', level: 'info' });
    if (!dirtyRef.current.routing) {
      setHosts(cfg.mediaRouting?.hosts?.join('\n') ?? '');
      setMode(cfg.mediaRouting?.mode ?? 'proxy');
    }
  }, [cfgRes.data]);

  const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

  async function saveBranding(e: React.FormEvent) {
    e.preventDefault();
    if (!branding || !writable || brandingRes.status !== 'ok' || busy) return;
    if (!HEX_COLOR.test(branding.accentColor) || !HEX_COLOR.test(branding.secondaryColor)) {
      setMsg(tr('adminSettingsColorInvalid'), 'error');
      return;
    }
    setBusy('branding');
    setMsg('');
    const out = await adminRequest<{ branding?: SiteBranding }>('/admin/branding', { method: 'PATCH', body: branding });
    setBusy(null);
    if (out.ok && out.data?.branding) {
      dirtyRef.current.branding = false;
      setBranding(out.data.branding);
      setMsg(tr('adminSettingsBrandingSaved'));
      window.dispatchEvent(new CustomEvent('jm-branding-updated', { detail: out.data.branding }));
      brandingRes.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function saveApp(e: React.FormEvent) {
    e.preventDefault();
    if (!app || !writable || appRes.status !== 'ok' || busy) return;
    try {
      const parsed = new URL(app.downloadUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
    } catch {
      setMsg(tr('adminSettingsUrlInvalid'), 'error');
      return;
    }
    if (!Number.isInteger(app.versionCode) || app.versionCode < 1 || !Number.isInteger(app.minSupportedVersionCode ?? 1) || (app.minSupportedVersionCode ?? 1) < 1) {
      setMsg(tr('adminSettingsVersionInvalid'), 'error');
      return;
    }
    if ((app.minSupportedVersionCode ?? 1) > app.versionCode) {
      setMsg(tr('adminConfigMinVersionTooHigh'), 'error');
      return;
    }
    setBusy('app');
    setMsg('');
    const out = await adminRequest<{ mobileApp?: MobileApp }>('/admin/config/mobile-app', {
      method: 'PATCH',
      body: {
        versionCode: Number(app.versionCode),
        versionName: app.versionName,
        minSupportedVersionCode: Number(app.minSupportedVersionCode ?? 1),
        downloadUrl: app.downloadUrl,
        releaseNotes: app.releaseNotes,
        channel: app.channel === 'beta' ? 'beta' : 'stable',
        forceUpdate: app.forceUpdate === true,
        updateMessage: app.updateMessage ?? '',
      },
    });
    setBusy(null);
    if (out.ok && out.data?.mobileApp) {
      dirtyRef.current.app = false;
      setApp(out.data.mobileApp);
      setMsg(tr('adminSettingsAppSaved'));
      appRes.retry();
      liveRes.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function saveAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    if (!writable || !configReady || busy) return;
    setBusy('announce');
    setMsg('');
    const out = await adminRequest<{ announcement?: Announcement | null }>('/admin/config/announcement', {
      method: 'PATCH',
      body: { text: announcement.text, level: announcement.level },
    });
    setBusy(null);
    if (out.ok) {
      dirtyRef.current.announcement = false;
      setAnnouncement(out.data?.announcement ?? { text: '', level: 'info' });
      setMsg(announcement.text.trim() ? tr('adminSettingsAnnouncementShown') : tr('adminSettingsAnnouncementCleared'));
      cfgRes.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function saveRouting(e: React.FormEvent) {
    e.preventDefault();
    if (!writable || !configReady || busy) return;
    setBusy('routing');
    setMsg('');
    const out = await adminRequest<{ mediaRouting?: MediaRouting }>('/admin/config/media-routing', {
      method: 'PATCH',
      body: { hosts: hosts.split(/[\n,]/).map((h) => h.trim()).filter(Boolean), mode },
    });
    setBusy(null);
    if (out.ok) {
      dirtyRef.current.routing = false;
      setMsg(tr('adminSettingsRoutingSaved'));
      cfgRes.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  const appTop = appRes.data?.mobileApp ?? null;

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={brandingRes.status} hasData={Boolean(branding)} />

      <AdminSection
        title={tr('adminSettingsBrandingTitle')}
        actions={<Link href="/admin/branding" style={{ ...btnGhost, textDecoration: 'none' }}>{tr('adminSettingsFullBranding')}</Link>}
      >
        {brandingRes.status === 'error' && (
          <ResourceMessage status={brandingRes.status} error={brandingRes.error} retry={brandingRes.retry} />
        )}
        {!branding ? (
          brandingRes.status !== 'error' && <ResourceMessage status={brandingRes.status} error={brandingRes.error} retry={brandingRes.retry} />
        ) : (
          <form onSubmit={saveBranding} onChange={() => { dirtyRef.current.branding = true; }} style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
              <div style={field}>
                <span style={label}>{tr('adminSettingsSiteName')}</span>
                <input name="brandName" style={inputBox} aria-label={tr('adminSettingsSiteName')} value={branding.brandName} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, brandName: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsTagline')}</span>
                <input name="tagline" style={inputBox} aria-label={tr('adminSettingsTagline')} value={branding.tagline} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, tagline: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsHeroTitle')}</span>
                <input name="heroTitle" style={inputBox} aria-label={tr('adminSettingsHeroTitle')} value={branding.heroTitle} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, heroTitle: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsHeroSubtitle')}</span>
                <input name="heroSubtitle" style={inputBox} aria-label={tr('adminSettingsHeroSubtitle')} value={branding.heroSubtitle} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, heroSubtitle: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('accentColorLabel')}</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="color" name="accentColorPicker" aria-label={tr('accentColorLabel')} value={HEX_COLOR.test(branding.accentColor) ? branding.accentColor : '#000000'} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, accentColor: e.target.value })}
                    style={{ width: 44, height: 44, padding: 2, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)' }} />
                  <input name="accentColor" style={{ ...inputBox, direction: 'ltr', flex: 1, minWidth: 0 }} dir="ltr" aria-label={tr('accentColorLabel')} value={branding.accentColor} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, accentColor: e.target.value })} />
                </div>
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsSecondary')}</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="color" name="secondaryColorPicker" aria-label={tr('adminSettingsSecondary')} value={HEX_COLOR.test(branding.secondaryColor) ? branding.secondaryColor : '#000000'} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, secondaryColor: e.target.value })}
                    style={{ width: 44, height: 44, padding: 2, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)' }} />
                  <input name="secondaryColor" style={{ ...inputBox, direction: 'ltr', flex: 1, minWidth: 0 }} dir="ltr" aria-label={tr('adminSettingsSecondary')} value={branding.secondaryColor} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, secondaryColor: e.target.value })} />
                </div>
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsFooterText')}</span>
                <input name="footerText" style={inputBox} aria-label={tr('adminSettingsFooterText')} value={branding.footerText} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, footerText: e.target.value })} />
              </div>
            </div>
            {writable && (
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="submit" style={btn} disabled={busy === 'branding'}>
                  <IconSave size={16} /> {busy === 'branding' ? tr('savingAction') : tr('adminSettingsSaveIdentity')}
                </button>
                <button type="button" style={btnGhost} disabled={brandingRes.status === 'loading'}
                  onClick={() => { dirtyRef.current.branding = false; brandingRes.retry(); }}>
                  <IconRefresh size={16} /> {tr('adminSettingsReload')}
                </button>
              </div>
            )}
          </form>
        )}
      </AdminSection>

      <AdminSection title={tr('adminSettingsAndroidTitle')}>
        {appTop ? (
          <p style={{ ...muted, marginBottom: 10 }}>
            {tr('adminSettingsLatestRelease', {
              name: appTop.versionName,
              code: num(appTop.versionCode),
              min: num(appTop.minSupportedVersionCode ?? 1),
            })}
          </p>
        ) : (
          <p style={{ ...muted, marginBottom: 10 }}>{tr('adminSettingsNoRelease')}</p>
        )}
        {appRes.status === 'error' && (
          <ResourceMessage status={appRes.status} error={appRes.error} retry={appRes.retry} />
        )}
        {!app ? (
          <>
            <AdminLoading status={appRes.status} />
            {appRes.status !== 'error' && <ResourceMessage status={appRes.status} error={appRes.error} retry={appRes.retry} />}
          </>
        ) : (
          <form onSubmit={saveApp} onChange={() => { dirtyRef.current.app = true; }} style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <div style={field}>
                <span style={label}>{tr('adminVersionName')}</span>
                <input name="versionName" style={{ ...inputBox, direction: 'ltr' }} dir="ltr" aria-label={tr('adminVersionName')} value={app.versionName} disabled={!writable}
                  onChange={(e) => setApp({ ...app, versionName: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminVersionCode')}</span>
                <input name="versionCode" style={inputBox} type="number" min={1} aria-label={tr('adminVersionCode')} value={app.versionCode} disabled={!writable}
                  onChange={(e) => setApp({ ...app, versionCode: Number(e.target.value) })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsMinVersion')}</span>
                <input name="minSupportedVersionCode" style={inputBox} type="number" min={1} aria-label={tr('adminSettingsMinVersion')} value={app.minSupportedVersionCode ?? 1} disabled={!writable}
                  onChange={(e) => setApp({ ...app, minSupportedVersionCode: Number(e.target.value) })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsDownloadUrl')}</span>
                <input name="downloadUrl" style={inputBox} dir="ltr" aria-label={tr('adminSettingsDownloadUrl')} value={app.downloadUrl} disabled={!writable}
                  onChange={(e) => setApp({ ...app, downloadUrl: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>{tr('adminSettingsChannel')}</span>
                <select name="channel" style={inputBox} aria-label={tr('adminSettingsChannel')} value={app.channel === 'beta' ? 'beta' : 'stable'} disabled={!writable}
                  onChange={(e) => setApp({ ...app, channel: e.target.value === 'beta' ? 'beta' : 'stable' })}>
                  <option value="stable">{tr('adminSettingsChannelStable')}</option>
                  <option value="beta">{tr('adminSettingsChannelBeta')}</option>
                </select>
                <span className="adm-hint">{tr('adminSettingsChannelHint')}</span>
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, cursor: writable ? 'pointer' : 'default' }}>
              <input
                name="forceUpdate"
                type="checkbox"
                checked={app.forceUpdate === true}
                disabled={!writable}
                onChange={(e) => setApp({ ...app, forceUpdate: e.target.checked })}
                style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
              />
              <span style={label}>{tr('adminSettingsForceUpdate')}</span>
            </label>
            <span className="adm-hint" style={{ marginTop: -6 }}>{tr('adminSettingsForceUpdateHint')}</span>
            <div style={field}>
              <span style={label}>{tr('adminSettingsUpdateMessage')}</span>
              <input name="updateMessage" style={inputBox} maxLength={200} aria-label={tr('adminSettingsUpdateMessage')}
                placeholder={tr('adminSettingsUpdateMessagePlaceholder')} value={app.updateMessage ?? ''} disabled={!writable}
                onChange={(e) => setApp({ ...app, updateMessage: e.target.value })} />
            </div>
            <div style={field}>
              <span style={label}>{tr('adminSettingsChangelog')}</span>
              <textarea name="releaseNotes" style={{ ...inputBox, minHeight: 74 }} aria-label={tr('adminSettingsChangelog')} value={app.releaseNotes} disabled={!writable}
                onChange={(e) => setApp({ ...app, releaseNotes: e.target.value })} />
            </div>
            {writable && (
              <div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button type="submit" style={btn} disabled={busy === 'app'}>
                    <IconSave size={16} /> {busy === 'app' ? tr('savingAction') : tr('adminSettingsSaveApp')}
                  </button>
                  <button type="button" style={btnGhost} disabled={appRes.status === 'loading'}
                    onClick={() => { dirtyRef.current.app = false; appRes.retry(); }}>
                    <IconRefresh size={16} /> {tr('adminSettingsReload')}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}

        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)', display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>{tr('adminSettingsLiveTitle')}</strong>
            <button
              type="button"
              style={btnGhost}
              onClick={() => liveRes.retry()}
              disabled={liveRes.status === 'loading'}
            >
              <IconRefresh size={14} /> {tr('adminSettingsLiveUpdate')}
            </button>
          </div>
          <p style={{ ...muted, margin: 0 }}>{tr('adminSettingsLiveHint')}</p>
          {liveRes.status === 'loading' && liveRes.data === null ? (
            <div className="adm-skeleton" style={{ height: 74, borderRadius: 12 }} />
          ) : liveRes.data?.android ? (
            <div className="adm-kpis" style={{ marginBottom: 0 }}>
              <Kpi
                label={tr('adminSettingsLiveVersion')}
                value={`${liveRes.data.android.versionName} (${num(liveRes.data.android.versionCode)})`}
                hint={liveRes.data.android.publishedAt ? dateTime(liveRes.data.android.publishedAt) : undefined}
              />
              <Kpi
                label={tr('adminSettingsChannel')}
                value={liveRes.data.android.channel === 'beta' ? tr('adminSettingsChannelBeta') : tr('adminSettingsChannelStable')}
              />
              <Kpi
                label={tr('adminSettingsLivePolicy')}
                value={
                  liveRes.data.android.forceUpdate || liveRes.data.android.minSupportedVersionCode > 1
                    ? tr('adminSettingsLiveMandatory')
                    : tr('adminSettingsLiveOptional')
                }
                hint={
                  liveRes.data.android.forceUpdate
                    ? tr('adminSettingsForceUpdate')
                    : liveRes.data.android.minSupportedVersionCode > 1
                      ? tr('adminSettingsLiveMandatoryMin', { min: num(liveRes.data.android.minSupportedVersionCode) })
                      : undefined
                }
                tone={liveRes.data.android.forceUpdate ? 'warn' : undefined}
              />
            </div>
          ) : (
            <ResourceMessage status={liveRes.status} error={liveRes.error} retry={liveRes.retry} />
          )}
        </div>
      </AdminSection>

      <AdminSection title={tr('adminSettingsAnnouncementTitle')}>
        <ResourceMessage status={cfgRes.status} error={cfgRes.error} retry={cfgRes.retry} />
        <form onSubmit={saveAnnouncement} onChange={() => { dirtyRef.current.announcement = true; }} style={{ display: 'grid', gap: 12 }}>
          <fieldset disabled={!writable || !configReady || busy !== null} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
            <div style={field}>
              <span style={label}>{tr('adminSettingsText')}</span>
              <input name="announcementText" style={inputBox} aria-label={tr('adminSettingsText')} value={announcement.text} disabled={!writable}
                placeholder={tr('adminSettingsAnnouncementPlaceholder')}
                onChange={(e) => setAnnouncement({ ...announcement, text: e.target.value })} />
            </div>
            <div style={field}>
              <span style={label}>{tr('adminSettingsType')}</span>
              <select name="announcementLevel" style={inputBox} aria-label={tr('adminSettingsType')} value={announcement.level} disabled={!writable}
                onChange={(e) => setAnnouncement({ ...announcement, level: e.target.value === 'warning' ? 'warning' : 'info' })}>
                <option value="info">{tr('adminSettingsInfo')}</option>
                <option value="warning">{tr('adminSettingsWarning')}</option>
              </select>
            </div>
          </div>
          {writable && (
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="submit" style={btn} disabled={busy === 'announce'}>
                <IconSave size={16} /> {busy === 'announce' ? tr('savingAction') : tr('adminSettingsSaveAnnouncement')}
              </button>
              <button type="button" style={btnGhost} disabled={busy === 'announce'}
                onClick={() => {
                  if (!writable || !configReady || busy) return;
                  setBusy('announce');
                  void adminRequest('/admin/config/announcement', { method: 'PATCH', body: { text: '', level: 'info' } }).then((out) => {
                    setBusy(null);
                    if (out.ok) {
                      dirtyRef.current.announcement = false;
                      setAnnouncement({ text: '', level: 'info' });
                      setMsg(tr('adminSettingsAnnouncementCleared'), 'ok');
                      cfgRes.retry();
                    } else setMsg(out.error ?? tr('error'), 'error');
                  });
                }}>
                {tr('adminSettingsClear')}
              </button>
            </div>
          )}
          </fieldset>
        </form>
      </AdminSection>

      <AdminSection title={tr('adminSettingsRoutingTitle')}>
        <p style={{ ...muted, marginBottom: 10 }}>
          {tr('adminSettingsRoutingHint')}
        </p>
        <ResourceMessage status={cfgRes.status} error={cfgRes.error} retry={cfgRes.retry} />
        <form onSubmit={saveRouting} onChange={() => { dirtyRef.current.routing = true; }} style={{ display: 'grid', gap: 12 }}>
          <fieldset disabled={!writable || !configReady || busy !== null} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'grid', gap: 12 }}>
          <div style={field}>
            <span style={label}>{tr('adminSettingsHosts')}</span>
            <textarea name="mediaHosts" style={{ ...inputBox, minHeight: 84 }} dir="ltr" aria-label={tr('adminSettingsHosts')} value={hosts} disabled={!writable}
              onChange={(e) => setHosts(e.target.value)} />
          </div>
          <div style={field}>
            <span style={label}>{tr('adminSettingsMode')}</span>
            <select name="mediaRoutingMode" style={inputBox} aria-label={tr('adminSettingsMode')} value={mode} disabled={!writable}
              onChange={(e) => setMode(e.target.value === 'direct' ? 'direct' : 'proxy')}>
              <option value="proxy">{tr('adminSettingsProxyOption')}</option>
              <option value="direct">{tr('adminSettingsDirectOption')}</option>
            </select>
          </div>
          {writable && (
            <div>
              <button type="submit" style={btn} disabled={busy === 'routing'}>
                <IconSave size={16} /> {busy === 'routing' ? tr('savingAction') : tr('adminSettingsSaveRouting')}
              </button>
            </div>
          )}
          </fieldset>
        </form>
      </AdminSection>

      <MaintenanceCacheSections />

      <AdminSection title={tr('adminSettingsOtherTitle')}>
        <div style={row}>
          <span>{tr('adminSettingsFlagsAndRetention')}</span>
          <Link href="/admin/config" style={{ ...btnGhost, textDecoration: 'none' }}>{tr('adminSettingsOpen')}</Link>
        </div>
        <div style={row}>
          <span>{tr('adminSettingsBackupRestore')}</span>
          <Link href="/admin/backups" style={{ ...btnGhost, textDecoration: 'none' }}>{tr('adminSettingsOpen')}</Link>
        </div>
        <div style={row}>
          <span>{tr('adminSettingsServicesHealth')}</span>
          <Link href="/admin/metrics" style={{ ...btnGhost, textDecoration: 'none' }}>{tr('adminSettingsOpen')}</Link>
        </div>
        <div style={row}>
          <span>{tr('adminSettingsAuditReport')}</span>
          <Link href="/admin/audit" style={{ ...btnGhost, textDecoration: 'none' }}>{tr('adminSettingsOpen')}</Link>
        </div>
      </AdminSection>
    </AdminGate>
  );
}
