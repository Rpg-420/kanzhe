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

// Both APKs live under the same release directory so a release never points
// one architecture at an unrelated mirror.
const APK_BASE = 'https://kanzhe.ir/downloads';
const APK = `${APK_BASE}/jamio-mobile.apk`;
const APK_32 = `${APK_BASE}/jamio-mobile-v7a.apk`;

export default function InstallPage() {
  const { t } = useLocale();

  return (
    <main id="main" style={{ maxWidth: 820, margin: '0 auto', padding: '32px 20px 72px' }}>
      <h1 style={{ fontSize: 26, marginBottom: 6 }}>نصب کانژه</h1>
      <p style={{ color: 'var(--muted)', marginTop: 0 }}>
        دو راه دارید: نصب سبک بدون هیچ هشدار (وب‌اپ)، یا اپ کامل اندروید که امکانات بیشتری دارد.
      </p>

      <section style={card}>
        <h2 style={h2}>۱) نصب وب‌اپ — بدون هشدار امنیتی</h2>
        <p style={p}>
          کانژه یک وب‌اپ نصب‌شدنی (PWA) است. آیکون آن روی صفحهٔ اصلی می‌نشیند، تمام‌صفحه باز می‌شود و
          هیچ اسکن Play Protect هم در کار نیست.
        </p>
        <ol style={list}>
          <li>همین سایت را در <b>Chrome</b> (اندروید) یا <b>Safari</b> (آیفون) باز کنید.</li>
          <li>
            در اندروید از منوی سه‌نقطه «<b>Add to Home screen</b>» / «افزودن به صفحهٔ اصلی» را بزنید.
            در آیفون دکمهٔ اشتراک‌گذاری ← «Add to Home Screen».
          </li>
          <li>آیکون کانژه مثل یک اپ باز می‌شود؛ آفلاین هم صفحهٔ آخرین‌ها را نشان می‌دهد.</li>
        </ol>
      </section>

      <section style={card}>
        <h2 style={h2}>۲) نصب اپ کامل اندروید (APK)</h2>
        <p style={p}>
          نسخهٔ ۶۴ بیتی برای تقریباً همهٔ گوشی‌های امروزی مناسب است؛ اگر گوشی قدیمی‌تر است، نسخهٔ ۳۲ بیتی
          را نصب کنید.
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '14px 0' }}>
          <a href={APK} download style={primary}>دریافت APK (۶۴ بیتی)</a>
          <a href={APK_32} download style={secondary}>نسخهٔ ۳۲ بیتی</a>
        </div>
        <ol style={list}>
          <li>فایل را دانلود کنید و روی آن بزنید.</li>
          <li>
            اگر اندروید اجازه نداد: <b>Settings → Apps → Special access → Install unknown apps</b> و
            برای مرورگر مورد استفاده «Allow» را فعال کنید.
          </li>
          <li>روی «Install» بزنید؛ نصب چند ثانیه طول می‌کشد.</li>
        </ol>
        <p style={{ ...p, color: 'var(--muted)' }}>
          اپ بعد از این خودش نسخهٔ تازه را پیشنهاد می‌دهد و در جا آپدیت می‌شود.
        </p>
      </section>

      <section style={card}>
        <h2 style={h2}>۳) آن پیام «Play Protect» چیست؟</h2>
        <p style={p}>
          وقتی اپی از بیرون فروشگاه گوگل نصب شود، گوشی خودش فایل را با سرویس Play Protect اسکن می‌کند و
          می‌نویسد «این اپ را قبلاً ندیده‌ام» یا «برای بررسی ارسال شد». این پیام <b>از داخل اپ قابل حذف
          نیست</b> و نشانهٔ مشکل نیست؛ فقط یعنی گوگل این بیلد را نمی‌شناسد.
        </p>
        <p style={p}>سه راه برای ندیدنش:</p>
        <ul style={list}>
          <li>از وب‌اپ بالا استفاده کنید (هیچ فایلی نصب نمی‌شود).</li>
          <li>
            در صفحهٔ «نصب» بزنید روی «<b>Install anyway</b>» / «نصب با وجود هشدار»؛ اسکن فقط یک هشدار
            است.
          </li>
          <li>
            یا در Play Store ← پروفایل ← <b>Play Protect</b> ← آیکون چرخ‌دنده، «Scan apps with Play
            Protect» را برای این دستگاه خاموش کنید (توصیهٔ عمومی نیست، ولی جلوی پیام را می‌گیرد).
          </li>
        </ul>
        <p style={{ ...p, color: 'var(--muted)' }}>
          ما هر نسخه را با کلید ثابت امضا می‌کنیم؛ با افزایش تعداد نصب، این هشدار در دستگاه‌ها کم‌رنگ
          می‌شود.
        </p>
      </section>

      <p style={{ color: 'var(--muted)', fontSize: 13 }}>
        {t('appName')} — پخش موسیقی فارسی و جهانی، خودمیزبان.
      </p>
    </main>
  );
}

const card: React.CSSProperties = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 18,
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
