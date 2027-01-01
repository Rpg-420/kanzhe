'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { IconDownload, IconGlobe, IconTv } from '../components/Icons';
import { useLocale } from '../i18n';
import styles from './downloads.module.css';

const origin = 'https://kanzhe.ir/downloads/';
const github = 'https://github.com/Rpg-420/kanzhe/releases/tag/';
const desktop = [
  ['Windows', 'MSI · x64', 'x64_en-US.msi', 3211264],
  ['macOS', 'DMG · Intel + Apple Silicon', 'universal.dmg', 6664653],
  ['Linux', 'AppImage · x64', 'amd64.AppImage', 82999800],
] as const;
const current = { versionName: '0.9.49', versionCode: 122, sizeBytes: 22928564,
  apkUrl: origin + 'kanzhe-mobile-122-0.9.49-arm64.apk', apkUrl32: origin + 'kanzhe-mobile-122-0.9.49-v7a.apk',
  apkUrlUniversal: origin + 'kanzhe-mobile-122-0.9.49-universal.apk' };
type Release = typeof current & { notes?: string; aabUrl?: string | null };
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
const installer = (file: string) => `${origin}Radio.Kanzhe_0.1.2_${file}`;

export default function AppsPage() {
  const { locale } = useLocale();
  const fa = locale === 'fa';
  const [release, setRelease] = useState<Release>(current);
  const [device, setDevice] = useState('Android');
  useEffect(() => {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    setDevice(ios ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
      : /Macintosh/.test(ua) ? 'macOS' : /Linux x86_64/.test(ua) ? 'Linux' : 'Web');
    const controller = new AbortController();
    void fetch('/api/v1/app/release', { cache: 'no-store', signal: controller.signal })
      .then((r) => r.ok ? r.json() : null).then((data) => {
        const rel: Release | undefined = data?.release;
        if (rel && rel.versionCode >= current.versionCode && rel.versionName && rel.sizeBytes > 0 &&
          [rel.apkUrl, rel.apkUrl32, rel.apkUrlUniversal].every(url => url?.startsWith(origin) && url.endsWith('.apk'))) setRelease(rel);
      }).catch(() => { /* The bundled release remains available offline. */ });
    return () => controller.abort();
  }, []);
  const pc = desktop.find(([os]) => os === device);
  const web = device === 'iOS' || device === 'Web';
  const name = device === 'Android' && fa ? 'اندروید' : device;
  return (
    <div id="main" className={styles.hub}>
      <section className={styles.lead}>
        <div className={styles.copy}>
          <span className={styles.label}>{fa ? 'دانلود و نصب' : 'Download & install'}</span>
          <h1>{fa ? 'کانژه برای ' : 'Kanzhe for '}<bdi>{name}</bdi></h1>
          {web ? <>
            <p>{fa ? 'نسخهٔ وب را مثل یک اپ به صفحهٔ اصلی اضافه کن.' : 'Add the web player to your home screen.'}</p>
            <a className={styles.primary} href="#webapp"><IconGlobe size={20} />{fa ? 'روش نصب وب‌اپ' : 'Install the web app'}</a>
          </> : <>
            <p dir="ltr">{pc ? `v0.1.2 · ${pc[1]} · ${mb(pc[3])}` : `v${release.versionName} · ARM64 · ${mb(release.sizeBytes)}`}</p>
            <a className={styles.primary} href={pc ? installer(pc[2]) : release.apkUrl} download><IconDownload size={20} />{fa ? 'دانلود مستقیم' : 'Download'} <bdi>{pc ? pc[1].split(' ')[0] : 'APK'}</bdi></a>
          </>}
          <a className={styles.other} href="#all-apps">{fa ? 'همهٔ نسخه‌ها' : 'All versions'}</a>
        </div>
        <div className={styles.record} aria-hidden="true"><Image src="/icon-192.png" width={76} height={76} alt="" /></div>
      </section>
      <div className={styles.columns} id="all-apps">
        <section>
          <h2><IconDownload size={21} />{fa ? 'اندروید' : 'Android'} <small dir="ltr">v{release.versionName}</small></h2>
          {([
            ['ARM64', fa ? 'پیشنهادی برای بیشتر گوشی‌ها' : 'Most modern phones', release.apkUrl, release.sizeBytes],
            ['Universal', fa ? 'اگر معماری گوشی را نمی‌دانی' : 'If unsure which to choose', release.apkUrlUniversal, 58190021],
            ['ARMv7', fa ? 'برای گوشی‌های ۳۲ بیتی' : 'Older 32-bit phones', release.apkUrl32, 19026908],
          ] as const).map(([title, hint, url, bytes]) => <a key={title} className={styles.row} href={url} download>
            <span><b dir="ltr">{title}</b><small>{hint}</small></span>
            <small dir="ltr">{title === 'ARM64' || release.versionCode === current.versionCode ? mb(bytes) : 'APK'}</small><IconDownload size={18} />
          </a>)}
          <div className={styles.links}><Link href="/install">{fa ? 'راهنمای نصب' : 'Installation guide'}</Link><a href={`${github}mobile-v${release.versionName}`}>GitHub</a>{release.aabUrl && <a href={release.aabUrl} download>{fa ? <>AAB فروشگاه‌ها <small dir="ltr">Google Play · بازار · مایکت</small></> : 'Store AAB'}</a>}</div>
          {release.notes && <details><summary>{fa ? 'تغییرات این نسخه' : 'Release notes'}</summary><p dir="auto">{release.notes}</p></details>}
        </section>
        <section>
          <h2><IconTv size={21} />{fa ? 'کامپیوتر' : 'Desktop'} <small dir="ltr">v0.1.2</small></h2>
          {desktop.map(([os, format, file, bytes]) => <a key={os} className={styles.row} href={installer(file)} download>
            <span><b>{os}</b><small dir="ltr">{format}</small></span><small dir="ltr">{mb(bytes)}</small><IconDownload size={18} />
          </a>)}
          <div className={styles.links}><a href={`${github}desktop-v0.1.2`}>{fa ? 'دانلود از گیت‌هاب و بررسی هش' : 'GitHub downloads & checksums'}</a></div>
        </section>
      </div>
      <section id="webapp" className={styles.web}>
        <h2><IconGlobe size={21} />{fa ? 'آیفون، آیپد و وب‌اپ' : 'iPhone, iPad & web app'}</h2>
        <p>{fa ? 'در سافاری، دکمهٔ اشتراک‌گذاری و سپس «افزودن به صفحهٔ اصلی» (Add to Home Screen) را بزن. در کروم، از منوی مرورگر «نصب برنامه» را انتخاب کن.' : 'In Safari, choose Share, then Add to Home Screen. In Chrome, choose Install app from the browser menu.'}</p>
        <Link href="/">{fa ? 'باز کردن پخش‌کنندهٔ وب' : 'Open web player'}</Link>
      </section>
      <div className={styles.social}>{fa ? 'کانژه در پیام‌رسان‌ها' : 'Community'}
        <a href="https://t.me/kanzhebot">{fa ? 'ربات تلگرام' : 'Telegram bot'}</a><a href="https://ble.ir/kanzhebot">{fa ? 'ربات بله' : 'Bale bot'}</a>
        <a href="https://t.me/RadioKanzhe">{fa ? 'کانال تلگرام' : 'Telegram channel'}</a><a href="https://ble.ir/radiokanzhe">{fa ? 'کانال بله' : 'Bale channel'}</a>
      </div>
    </div>
  );
}
