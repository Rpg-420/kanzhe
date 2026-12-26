'use client';

/**
 * /install — the only honest answer to «چطور اپ را نصب کنم و این هشدار گوگل چیست؟»
 *
 * The APK is sideloaded, so Android's Play Protect shows an "unrecognised app"
 * notice that no app can suppress from the inside — it is the *device* scanning
 * an unknown APK. Users were being handed a bare download link and left to guess.
 * This page offers the no-warning path first (installable web app), then the APK
 * with the exact steps and what that notice actually means.
 */
import { useLocale } from '../i18n';
import { CommunityLinks } from '../community-links';

// Both APKs live under the same release directory so a release never points
// one architecture at an unrelated mirror.
const APK_BASE = 'https://kanzhe.ir/downloads';
const APK = `${APK_BASE}/kanzhe-mobile.apk`;
const APK_32 = `${APK_BASE}/kanzhe-mobile-v7a.apk`;

export default function InstallPage() {
  const { t } = useLocale();

  return (
    <main id="main" style={{ maxWidth: 820, margin: '0 auto', padding: '32px 20px 72px' }}>
      <h1 style={{ fontSize: 26, marginBottom: 6 }}>{t('installTitle')}</h1>
      <p style={{ color: 'var(--muted)', marginTop: 0 }}>
        {t('installIntro')}
      </p>

      <section style={card}>
        <h2 style={h2}>{t('installPwaTitle')}</h2>
        <p style={p}>{t('installPwaBody')}</p>
        <ol style={list}>
          <li>{t('installPwaStep1')}</li>
          <li>{t('installPwaStep2')}</li>
          <li>{t('installPwaStep3')}</li>
        </ol>
      </section>

      <section style={card}>
        <h2 style={h2}>{t('installApkTitle')}</h2>
        <p style={p}>{t('installApkBody')}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '14px 0' }}>
          <a href={APK} download style={primary}>{t('installApk64')}</a>
          <a href={APK_32} download style={secondary}>{t('installApk32')}</a>
        </div>
        <ol style={list}>
          <li>{t('installApkStep1')}</li>
          <li>{t('installApkStep2')}</li>
          <li>{t('installApkStep3')}</li>
        </ol>
        <p style={{ ...p, color: 'var(--muted)' }}>{t('installApkUpdates')}</p>
      </section>

      <section style={card}>
        <h2 style={h2}>{t('installProtectTitle')}</h2>
        <p style={p}>{t('installProtectBody')}</p>
        <p style={p}>{t('installProtectWays')}</p>
        <ul style={list}>
          <li>{t('installProtectWay1')}</li>
          <li>{t('installProtectWay2')}</li>
          <li>{t('installProtectWay3')}</li>
        </ul>
        <p style={{ ...p, color: 'var(--muted)' }}>{t('installSigningNote')}</p>
      </section>

      <CommunityLinks />

      <p style={{ color: 'var(--muted)', fontSize: 13 }}>
        {t('installFooter', { app: t('appName') })}
      </p>
    </main>
  );
}

const card: React.CSSProperties = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 16,
  padding: '18px 20px',
  marginBottom: 16,
};
const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 8px' };
const p: React.CSSProperties = { fontSize: 14, lineHeight: 1.9, margin: '6px 0' };
const list: React.CSSProperties = { fontSize: 14, lineHeight: 2, paddingInlineStart: 20, margin: '8px 0' };
const primary: React.CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  fontWeight: 700,
  padding: '11px 18px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 14,
};
const secondary: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  padding: '11px 18px',
  borderRadius: 12,
  textDecoration: 'none',
  fontSize: 14,
};
