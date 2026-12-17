'use client';

/**
 * /admin/settings — the one screen where the *product* is configured, not the
 * catalogue.
 *
 * The panel already had the endpoints (branding, mobile-app, announcement,
 * media-routing) but they were scattered: branding had its own page, the app
 * version and the announcement were only editable by hand against the API. This
 * screen gathers the settings that change what the site and the app *are* —
 * their name, colours, store/update behaviour, the banner, and where audio is
 * fetched from — and links out to the screens that own the rest.
 *
 * Permission model is unchanged: everything here is gated by `config:read` /
 * `config:write`, and hiding a control is presentation only — the API enforces.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { IconRefresh, IconSave } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted, row } from '../admin-ui';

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
  const { t: tr } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');

  const brandingRes = useResource<{ branding?: SiteBranding }>(allowed ? '/admin/branding' : null);
  const appRes = useResource<{ mobileApp?: MobileApp | null }>(allowed ? '/admin/config/mobile-app' : null);
  const cfgRes = useResource<ConfigPayload>(allowed ? '/config' : null);

  const [branding, setBranding] = useState<SiteBranding | null>(null);
  const [app, setApp] = useState<MobileApp | null>(null);
  const [announcement, setAnnouncement] = useState<Announcement>({ text: '', level: 'info' });
  const [hosts, setHosts] = useState('');
  const [mode, setMode] = useState<'proxy' | 'direct'>('proxy');
  const [busy, setBusy] = useState<string | null>(null);

  // Sync whenever a fresh response arrives — including the «بازخوانی» reload —
  // so the form reflects the server instead of freezing the first payload.
  useEffect(() => {
    if (brandingRes.data?.branding) setBranding(brandingRes.data.branding);
  }, [brandingRes.data]);

  useEffect(() => {
    const res = appRes.data;
    if (res && !app) {
      // A fresh install has no row yet: the fields still need a sensible start,
      // so it seeds from what is actually published rather than from zero.
      setApp(
        res.mobileApp ?? {
          versionCode: 1,
          versionName: '1.0.0',
          minSupportedVersionCode: 1,
          downloadUrl: 'https://kanzhe.ir/downloads/jamio-mobile.apk',
          releaseNotes: '',
        },
      );
    }
  }, [appRes.data, app]);

  useEffect(() => {
    const cfg = cfgRes.data;
    if (!cfg) return;
    if (cfg.announcement) setAnnouncement(cfg.announcement);
    if (cfg.mediaRouting?.hosts) setHosts(cfg.mediaRouting.hosts.join('\n'));
    if (cfg.mediaRouting?.mode) setMode(cfg.mediaRouting.mode);
  }, [cfgRes.data]);

  async function saveBranding(e: React.FormEvent) {
    e.preventDefault();
    if (!branding) return;
    setBusy('branding');
    setMsg('');
    const out = await adminRequest<{ branding?: SiteBranding }>('/admin/branding', { method: 'PATCH', body: branding });
    setBusy(null);
    if (out.ok && out.data?.branding) {
      setBranding(out.data.branding);
      setMsg('هویت سایت ذخیره و در کل سایت اعمال شد.');
      window.dispatchEvent(new CustomEvent('jm-branding-updated', { detail: out.data.branding }));
      brandingRes.retry();
    } else {
      setMsg(out.error ?? tr('error'));
    }
  }

  async function saveApp(e: React.FormEvent) {
    e.preventDefault();
    if (!app) return;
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
      },
    });
    setBusy(null);
    if (out.ok && out.data?.mobileApp) {
      setApp(out.data.mobileApp);
      setMsg('تنظیمات اپلیکیشن ذخیره شد؛ اپ در اجرای بعدی همان را می‌بیند.');
      appRes.retry();
    } else {
      setMsg(out.error ?? tr('error'));
    }
  }

  async function saveAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    setBusy('announce');
    setMsg('');
    const out = await adminRequest<{ announcement?: Announcement | null }>('/admin/config/announcement', {
      method: 'PATCH',
      body: { text: announcement.text, level: announcement.level },
    });
    setBusy(null);
    if (out.ok) {
      setAnnouncement(out.data?.announcement ?? { text: '', level: 'info' });
      setMsg(announcement.text.trim() ? 'اطلاعیه روی صفحهٔ خانه نمایش داده می‌شود.' : 'اطلاعیه پاک شد.');
      cfgRes.retry();
    } else {
      setMsg(out.error ?? tr('error'));
    }
  }

  async function saveRouting(e: React.FormEvent) {
    e.preventDefault();
    setBusy('routing');
    setMsg('');
    const out = await adminRequest<{ mediaRouting?: MediaRouting }>('/admin/config/media-routing', {
      method: 'PATCH',
      body: { hosts: hosts.split(/[\n,]/).map((h) => h.trim()).filter(Boolean), mode },
    });
    setBusy(null);
    if (out.ok) {
      setMsg('مسیر رسانه ذخیره شد؛ کلاینت‌ها از آدرس جدید صدا می‌گیرند.');
      cfgRes.retry();
    } else {
      setMsg(out.error ?? tr('error'));
    }
  }

  const appTop = appRes.data?.mobileApp ?? null;

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={brandingRes.status} hasData={Boolean(branding)} />

      <AdminSection
        title="هویت سایت"
        actions={<Link href="/admin/branding" style={{ ...btnGhost, textDecoration: 'none' }}>تنظیمات کامل برند</Link>}
      >
        {!branding ? (
          <ResourceMessage status={brandingRes.status} error={brandingRes.error} retry={brandingRes.retry} />
        ) : (
          <form onSubmit={saveBranding} style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
              <div style={field}>
                <span style={label}>نام سایت</span>
                <input style={inputBox} value={branding.brandName} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, brandName: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>شعار</span>
                <input style={inputBox} value={branding.tagline} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, tagline: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>عنوان هیرو</span>
                <input style={inputBox} value={branding.heroTitle} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, heroTitle: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>زیرعنوان هیرو</span>
                <input style={inputBox} value={branding.heroSubtitle} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, heroSubtitle: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>رنگ اصلی</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="color" value={branding.accentColor} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, accentColor: e.target.value })}
                    style={{ width: 46, height: 38, padding: 2, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)' }} />
                  <input style={inputBox} value={branding.accentColor} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, accentColor: e.target.value })} />
                </div>
              </div>
              <div style={field}>
                <span style={label}>رنگ دوم</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="color" value={branding.secondaryColor} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, secondaryColor: e.target.value })}
                    style={{ width: 46, height: 38, padding: 2, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)' }} />
                  <input style={inputBox} value={branding.secondaryColor} disabled={!writable}
                    onChange={(e) => setBranding({ ...branding, secondaryColor: e.target.value })} />
                </div>
              </div>
              <div style={field}>
                <span style={label}>متن فوتر</span>
                <input style={inputBox} value={branding.footerText} disabled={!writable}
                  onChange={(e) => setBranding({ ...branding, footerText: e.target.value })} />
              </div>
            </div>
            {writable && (
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="submit" style={btn} disabled={busy === 'branding'}>
                  <IconSave size={16} /> {busy === 'branding' ? 'در حال ذخیره…' : 'ذخیرهٔ هویت'}
                </button>
                <button type="button" style={btnGhost} disabled={brandingRes.status === 'loading'} onClick={() => brandingRes.retry()}>
                  <IconRefresh size={16} /> بازخوانی
                </button>
              </div>
            )}
          </form>
        )}
      </AdminSection>

      <AdminSection title="اپلیکیشن اندروید">
        {appTop ? (
          <p style={{ ...muted, marginBottom: 10 }}>
            آخرین نسخهٔ منتشرشده روی سرور: <b>{appTop.versionName}</b> (کد {appTop.versionCode}) — حداقل نسخهٔ مجاز{' '}
            <b>{appTop.minSupportedVersionCode ?? 1}</b>
          </p>
        ) : (
          <p style={{ ...muted, marginBottom: 10 }}>هنوز نسخه‌ای در تنظیمات ثبت نشده؛ اولین ذخیره آن را ایجاد می‌کند.</p>
        )}
        {!app ? (
          <>
            <AdminLoading status={appRes.status} />
            <ResourceMessage status={appRes.status} error={appRes.error} retry={appRes.retry} />
          </>
        ) : (
          <form onSubmit={saveApp} style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <div style={field}>
                <span style={label}>versionName</span>
                <input style={inputBox} value={app.versionName} disabled={!writable}
                  onChange={(e) => setApp({ ...app, versionName: e.target.value })} />
              </div>
              <div style={field}>
                <span style={label}>versionCode</span>
                <input style={inputBox} type="number" min={1} value={app.versionCode} disabled={!writable}
                  onChange={(e) => setApp({ ...app, versionCode: Number(e.target.value) })} />
              </div>
              <div style={field}>
                <span style={label}>حداقل نسخهٔ مجاز (اجبار به آپدیت)</span>
                <input style={inputBox} type="number" min={1} value={app.minSupportedVersionCode ?? 1} disabled={!writable}
                  onChange={(e) => setApp({ ...app, minSupportedVersionCode: Number(e.target.value) })} />
              </div>
              <div style={field}>
                <span style={label}>آدرس دانلود</span>
                <input style={inputBox} dir="ltr" value={app.downloadUrl} disabled={!writable}
                  onChange={(e) => setApp({ ...app, downloadUrl: e.target.value })} />
              </div>
            </div>
            <div style={field}>
              <span style={label}>توضیح تغییرات (در اپ نمایش داده می‌شود)</span>
              <textarea style={{ ...inputBox, minHeight: 74 }} value={app.releaseNotes} disabled={!writable}
                onChange={(e) => setApp({ ...app, releaseNotes: e.target.value })} />
            </div>
            {writable && (
              <div>
                <button type="submit" style={btn} disabled={busy === 'app'}>
                  <IconSave size={16} /> {busy === 'app' ? 'در حال ذخیره…' : 'ذخیرهٔ اپ'}
                </button>
              </div>
            )}
          </form>
        )}
      </AdminSection>

      <AdminSection title="اطلاعیهٔ سراسری">
        <form onSubmit={saveAnnouncement} style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
            <div style={field}>
              <span style={label}>متن</span>
              <input style={inputBox} value={announcement.text} disabled={!writable}
                placeholder="مثلاً: امشب ساعت ۲۳ پخش زنده داریم"
                onChange={(e) => setAnnouncement({ ...announcement, text: e.target.value })} />
            </div>
            <div style={field}>
              <span style={label}>نوع</span>
              <select style={inputBox} value={announcement.level} disabled={!writable}
                onChange={(e) => setAnnouncement({ ...announcement, level: e.target.value === 'warning' ? 'warning' : 'info' })}>
                <option value="info">عادی</option>
                <option value="warning">هشدار</option>
              </select>
            </div>
          </div>
          {writable && (
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="submit" style={btn} disabled={busy === 'announce'}>
                <IconSave size={16} /> {busy === 'announce' ? 'در حال ذخیره…' : 'ذخیرهٔ اطلاعیه'}
              </button>
              <button type="button" style={btnGhost} disabled={busy === 'announce'}
                onClick={() => {
                  setAnnouncement({ text: '', level: 'info' });
                  void adminRequest('/admin/config/announcement', { method: 'PATCH', body: { text: '', level: 'info' } }).then((out) => {
                    if (out.ok) { setMsg('اطلاعیه پاک شد.'); cfgRes.retry(); } else setMsg(out.error ?? tr('error'));
                  });
                }}>
                پاک کردن
              </button>
            </div>
          )}
        </form>
      </AdminSection>

      <AdminSection title="مسیر رسانه و CDN">
        <p style={{ ...muted, marginBottom: 10 }}>
          کلاینت‌ها وقتی به فایل صوتی می‌رسند، اول این میزبان‌ها را امتحان می‌کنند. در حالت «direct» دامنهٔ خود سایت
          استفاده می‌شود.
        </p>
        <form onSubmit={saveRouting} style={{ display: 'grid', gap: 12 }}>
          <div style={field}>
            <span style={label}>میزبان‌ها (هر خط یک دامنه)</span>
            <textarea style={{ ...inputBox, minHeight: 84 }} dir="ltr" value={hosts} disabled={!writable}
              onChange={(e) => setHosts(e.target.value)} />
          </div>
          <div style={field}>
            <span style={label}>حالت</span>
            <select style={inputBox} value={mode} disabled={!writable}
              onChange={(e) => setMode(e.target.value === 'direct' ? 'direct' : 'proxy')}>
              <option value="proxy">proxy — از خود سرور عبور می‌دهد</option>
              <option value="direct">direct — مستقیم از دامنهٔ کلاینت</option>
            </select>
          </div>
          {writable && (
            <div>
              <button type="submit" style={btn} disabled={busy === 'routing'}>
                <IconSave size={16} /> {busy === 'routing' ? 'در حال ذخیره…' : 'ذخیرهٔ مسیر'}
              </button>
            </div>
          )}
        </form>
      </AdminSection>

      <AdminSection title="سایر تنظیمات سیستم">
        <div style={row}>
          <span>پرچم‌های ویژگی و بازهٔ نگهداشت داده</span>
          <Link href="/admin/config" style={{ ...btnGhost, textDecoration: 'none' }}>باز کردن</Link>
        </div>
        <div style={row}>
          <span>پشتیبان‌گیری و بازیابی</span>
          <Link href="/admin/backups" style={{ ...btnGhost, textDecoration: 'none' }}>باز کردن</Link>
        </div>
        <div style={row}>
          <span>بررسی سلامت سرویس‌ها</span>
          <Link href="/admin/health" style={{ ...btnGhost, textDecoration: 'none' }}>باز کردن</Link>
        </div>
        <div style={row}>
          <span>گزارش تغییرات (Audit)</span>
          <Link href="/admin/audit" style={{ ...btnGhost, textDecoration: 'none' }}>باز کردن</Link>
        </div>
      </AdminSection>
    </AdminGate>
  );
}
