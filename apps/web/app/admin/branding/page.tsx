'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '../../i18n';
import { IconRefresh, IconSave } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted } from '../admin-ui';

interface SiteBranding {
  brandName: string;
  tagline: string;
  description: string;
  logoLightUrl: string;
  logoDarkUrl: string;
  faviconUrl: string;
  accentColor: string;
  secondaryColor: string;
  heroTitle: string;
  heroSubtitle: string;
  footerText: string;
  seoKeywords: string;
  socialLinks: {
    telegram: string;
    instagram: string;
    github: string;
    website: string;
  };
}

export default function AdminBrandingPage() {
  const { t: tr } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');
  const res = useResource<{ branding?: SiteBranding }>(allowed ? '/admin/branding' : null);

  const [form, setForm] = useState<SiteBranding | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (res.data?.branding && !form) {
      setForm(res.data.branding);
    }
  }, [res.data, form]);

  async function saveBranding(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setMsg('');
    const out = await adminRequest<{ branding?: SiteBranding }>('/admin/branding', {
      method: 'PATCH',
      body: form,
    });
    setSaving(false);
    if (out.ok && out.data?.branding) {
      setForm(out.data.branding);
      setMsg(tr('adminBrandingSaved'));
      window.dispatchEvent(new CustomEvent('jm-branding-updated', { detail: out.data.branding }));
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'));
    }
  }

  async function resetDefaults() {
    // One click wipes the whole visual identity and every custom string, so it
    // asks first — the same contract as restore/purge/delete elsewhere.
    if (!window.confirm(tr('confirmResetBranding'))) return;
    setSaving(true);
    setMsg('');
    const out = await adminRequest<{ branding?: SiteBranding }>('/admin/branding/reset', {
      method: 'POST',
    });
    setSaving(false);
    if (out.ok && out.data?.branding) {
      setForm(out.data.branding);
      setMsg(tr('adminBrandingReset'));
      window.dispatchEvent(new CustomEvent('jm-branding-updated', { detail: out.data.branding }));
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'));
    }
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      {form && (
        <form onSubmit={(e) => void saveBranding(e)}>
          <AdminSection title={tr('adminBrandingSectionVisual')}>
            <div style={grid2}>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingPlatformName')}</span>
                <input
                  style={input}
                  value={form.brandName}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, brandName: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingTagline')}</span>
                <input
                  style={input}
                  value={form.tagline}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingAccent')}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    value={form.accentColor}
                    disabled={!writable}
                    onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                    style={{ width: 42, height: 34, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    dir="ltr"
                    style={{ ...input, direction: 'ltr' }}
                    value={form.accentColor}
                    disabled={!writable}
                    onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                  />
                </div>
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingSecondary')}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    value={form.secondaryColor}
                    disabled={!writable}
                    onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                    style={{ width: 42, height: 34, border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    dir="ltr"
                    style={{ ...input, direction: 'ltr' }}
                    value={form.secondaryColor}
                    disabled={!writable}
                    onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                  />
                </div>
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingLogoDark')}</span>
                <input
                  dir="ltr"
                  style={{ ...input, direction: 'ltr' }}
                  value={form.logoDarkUrl}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, logoDarkUrl: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingLogoLight')}</span>
                <input
                  dir="ltr"
                  style={{ ...input, direction: 'ltr' }}
                  value={form.logoLightUrl}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, logoLightUrl: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingFavicon')}</span>
                <input
                  dir="ltr"
                  style={{ ...input, direction: 'ltr' }}
                  value={form.faviconUrl}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, faviconUrl: e.target.value })}
                />
              </label>
            </div>
          </AdminSection>

          <AdminSection title={tr('adminBrandingSectionHome')}>
            <div style={grid2}>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingHeroTitle')}</span>
                <input
                  style={input}
                  value={form.heroTitle}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, heroTitle: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingHeroSubtitle')}</span>
                <input
                  style={input}
                  value={form.heroSubtitle}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, heroSubtitle: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingSeoDesc')}</span>
                <input
                  style={input}
                  value={form.description}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingSeoKeywords')}</span>
                <input
                  style={input}
                  value={form.seoKeywords}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, seoKeywords: e.target.value })}
                />
              </label>
              <label style={{ ...fieldWrap, gridColumn: '1 / -1' }}>
                <span style={label}>{tr('adminBrandingFooterText')}</span>
                <input
                  style={input}
                  value={form.footerText}
                  disabled={!writable}
                  onChange={(e) => setForm({ ...form, footerText: e.target.value })}
                />
              </label>
            </div>
          </AdminSection>

          <AdminSection title={tr('adminBrandingSectionSocial')}>
            <div style={grid2}>
              {([
                ['telegram', 'socialTelegram'],
                ['instagram', 'socialInstagram'],
                ['github', 'socialGithub'],
                ['website', 'socialWebsite'],
              ] as const).map(([net, labelKey]) => (
                <label key={net} style={fieldWrap}>
                  <span style={label}>{tr(labelKey)}</span>
                  <input
                    dir="ltr"
                    style={{ ...input, direction: 'ltr' }}
                    placeholder="https://..."
                    value={form.socialLinks[net]}
                    disabled={!writable}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        socialLinks: { ...form.socialLinks, [net]: e.target.value },
                      })
                    }
                  />
                </label>
              ))}
            </div>
          </AdminSection>

          {writable && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12 }}>
              <button type="submit" style={btn} disabled={saving}>
                {saving ? tr('loading') : (<><IconSave size={16} /> {tr('adminBrandingSaveAction')}</>)}
              </button>
              <button type="button" style={btnGhost} disabled={saving} onClick={() => void resetDefaults()}>
                <IconRefresh size={16} /> {tr('adminBrandingResetAction')}
              </button>
              <span style={muted}>{tr('adminBrandingLiveHint')}</span>
            </div>
          )}
        </form>
      )}
    </AdminGate>
  );
}

const grid2: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
  gap: 12,
};
const fieldWrap: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};
const label: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: 'var(--muted)',
};
