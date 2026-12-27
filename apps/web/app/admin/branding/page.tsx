'use client';

import { useEffect, useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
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
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('config');
  const writable = canWrite('config');
  const res = useResource<{ branding?: SiteBranding }>(allowed ? '/admin/branding' : null);

  const [form, setForm] = useState<SiteBranding | null>(null);
  const [saving, setSaving] = useState(false);
  // Follow the server while the form is untouched; a background reload or a
  // reset by another admin must not be ignored once hydration happened.
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (res.data?.branding && (!form || !dirty)) {
      setForm(res.data.branding);
    }
  }, [res.data, form, dirty]);

  function change(patch: Partial<SiteBranding>) {
    setDirty(true);
    setForm((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
  const isAssetUrl = (value: string) => {
    const v = value.trim();
    if (!v) return true;
    if (v.startsWith('/')) return !v.startsWith('//');
    try {
      const u = new URL(v);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch { return false; }
  };

  async function saveBranding(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setMsg('');
    // The API silently falls back on a bad colour or URL; refuse here so the
    // operator sees which field would have been ignored.
    if (!HEX_COLOR.test(form.accentColor.trim()) || !HEX_COLOR.test(form.secondaryColor.trim())) {
      setMsg(tr('adminSettingsColorInvalid'), 'error');
      return;
    }
    if (![form.logoLightUrl, form.logoDarkUrl, form.faviconUrl].every(isAssetUrl)) {
      setMsg(tr('adminBrandingAssetUrlInvalid'), 'error');
      return;
    }
    if (Object.values(form.socialLinks).some((url) => url.trim() !== '' && !isAssetUrl(url))) {
      setMsg(tr('adminBrandingSocialUrlInvalid'), 'error');
      return;
    }
    setSaving(true);
    setMsg('');
    const out = await adminRequest<{ branding?: SiteBranding }>('/admin/branding', {
      method: 'PATCH',
      body: form,
    });
    setSaving(false);
    if (out.ok && out.data?.branding) {
      setForm(out.data.branding);
      setDirty(false);
      setMsg(tr('adminBrandingSaved'));
      window.dispatchEvent(new CustomEvent('jm-branding-updated', { detail: out.data.branding }));
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function resetDefaults() {
    // One click wipes the whole visual identity and every custom string, so it
    // asks first — the same contract as restore/purge/delete elsewhere.
    if (!(await confirm(tr('confirmResetBranding')))) return;
    setSaving(true);
    setMsg('');
    const out = await adminRequest<{ branding?: SiteBranding }>('/admin/branding/reset', {
      method: 'POST',
    });
    setSaving(false);
    if (out.ok && out.data?.branding) {
      setForm(out.data.branding);
      setDirty(false);
      setMsg(tr('adminBrandingReset'));
      window.dispatchEvent(new CustomEvent('jm-branding-updated', { detail: out.data.branding }));
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      {form && (
        <form onSubmit={(e) => void saveBranding(e)}>
          <AdminSection title={tr('adminBrandingSectionVisual')}>
            <div style={grid2}>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingPlatformName')}</span>
                <input
                  name="brandName"
                  style={input}
                  maxLength={80}
                  value={form.brandName}
                  disabled={!writable}
                  onChange={(e) => change({ brandName: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingTagline')}</span>
                <input
                  name="tagline"
                  style={input}
                  maxLength={140}
                  value={form.tagline}
                  disabled={!writable}
                  onChange={(e) => change({ tagline: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingAccent')}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    name="accentColorPicker"
                    aria-label={tr('adminBrandingAccent')}
                    value={HEX_COLOR.test(form.accentColor) ? form.accentColor : '#1db9a3'}
                    disabled={!writable}
                    onChange={(e) => change({ accentColor: e.target.value })}
                    style={{ width: 44, height: 44, flex: 'none', border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    name="accentColor"
                    aria-label={tr('adminBrandingAccent')}
                    dir="ltr"
                    maxLength={7}
                    style={{ ...input, direction: 'ltr' }}
                    value={form.accentColor}
                    disabled={!writable}
                    onChange={(e) => change({ accentColor: e.target.value })}
                  />
                </div>
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingSecondary')}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    name="secondaryColorPicker"
                    aria-label={tr('adminBrandingSecondary')}
                    value={HEX_COLOR.test(form.secondaryColor) ? form.secondaryColor : '#e8a33d'}
                    disabled={!writable}
                    onChange={(e) => change({ secondaryColor: e.target.value })}
                    style={{ width: 44, height: 44, flex: 'none', border: 'none', background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    name="secondaryColor"
                    aria-label={tr('adminBrandingSecondary')}
                    dir="ltr"
                    maxLength={7}
                    style={{ ...input, direction: 'ltr' }}
                    value={form.secondaryColor}
                    disabled={!writable}
                    onChange={(e) => change({ secondaryColor: e.target.value })}
                  />
                </div>
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingLogoDark')}</span>
                <input
                  dir="ltr"
                  style={{ ...input, direction: 'ltr' }}
                  name="logoDarkUrl"
                  maxLength={500}
                  value={form.logoDarkUrl}
                  disabled={!writable}
                  onChange={(e) => change({ logoDarkUrl: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingLogoLight')}</span>
                <input
                  dir="ltr"
                  style={{ ...input, direction: 'ltr' }}
                  name="logoLightUrl"
                  maxLength={500}
                  value={form.logoLightUrl}
                  disabled={!writable}
                  onChange={(e) => change({ logoLightUrl: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingFavicon')}</span>
                <input
                  dir="ltr"
                  style={{ ...input, direction: 'ltr' }}
                  name="faviconUrl"
                  maxLength={500}
                  value={form.faviconUrl}
                  disabled={!writable}
                  onChange={(e) => change({ faviconUrl: e.target.value })}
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
                  name="heroTitle"
                  maxLength={140}
                  value={form.heroTitle}
                  disabled={!writable}
                  onChange={(e) => change({ heroTitle: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingHeroSubtitle')}</span>
                <input
                  style={input}
                  name="heroSubtitle"
                  maxLength={240}
                  value={form.heroSubtitle}
                  disabled={!writable}
                  onChange={(e) => change({ heroSubtitle: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingSeoDesc')}</span>
                <input
                  style={input}
                  name="description"
                  maxLength={320}
                  value={form.description}
                  disabled={!writable}
                  onChange={(e) => change({ description: e.target.value })}
                />
              </label>
              <label style={fieldWrap}>
                <span style={label}>{tr('adminBrandingSeoKeywords')}</span>
                <input
                  style={input}
                  name="seoKeywords"
                  maxLength={320}
                  value={form.seoKeywords}
                  disabled={!writable}
                  onChange={(e) => change({ seoKeywords: e.target.value })}
                />
              </label>
              <label style={{ ...fieldWrap, gridColumn: '1 / -1' }}>
                <span style={label}>{tr('adminBrandingFooterText')}</span>
                <input
                  style={input}
                  name="footerText"
                  maxLength={240}
                  value={form.footerText}
                  disabled={!writable}
                  onChange={(e) => change({ footerText: e.target.value })}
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
                    name={`social-${net}`}
                    maxLength={500}
                    placeholder="https://..."
                    value={form.socialLinks[net]}
                    disabled={!writable}
                    onChange={(e) => change({ socialLinks: { ...form.socialLinks, [net]: e.target.value } })}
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
