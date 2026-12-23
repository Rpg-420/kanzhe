'use client';

import Link from 'next/link';
import { useLocale } from '../i18n';

export default function PrivacyPage() {
  const { locale } = useLocale();
  const english = locale === 'en';
  const title = english ? 'Privacy policy' : 'سیاست حریم خصوصی';
  const paragraphs = english
    ? [
        ['Google sign-in', 'When you choose Google sign-in, Kanzhe requests only the openid, email, and profile permissions. Google provides a stable account identifier, email address, and display name. Kanzhe uses these details to create or identify your Kanzhe account and protect the sign-in flow. We do not request access to Gmail, Drive, contacts, or other Google services.'],
        ['Storage and sharing', 'The account identifier, email address, and display name are stored in Kanzhe’s account database while the account is active. The temporary Google access token is used to retrieve your profile and is not saved as an account credential. Kanzhe does not sell Google account information or use it for targeted advertising. Service infrastructure providers may process data as needed to host and operate Kanzhe, and information may be disclosed when required by law.'],
        ['Your choices', 'You can stop using Google sign-in at any time. You can request deletion of account data through the account security page or by contacting us at ahmadakd420@gmail.com. Existing Kanzhe accounts created with a password are not automatically linked to a Google account with the same email address.'],
        ['Contact', 'For questions about this policy or Google sign-in data, contact ahmadakd420@gmail.com.'],
      ]
    : [
        ['ورود با گوگل', 'وقتی ورود با گوگل را انتخاب می‌کنید، کانژه فقط مجوزهای openid، email و profile را درخواست می‌کند. گوگل شناسهٔ پایدار حساب، نشانی ایمیل و نام نمایشی را در اختیار کانژه می‌گذارد. از این اطلاعات برای ساختن یا شناسایی حساب کانژه و امن‌کردن فرایند ورود استفاده می‌کنیم. به Gmail، Drive، مخاطبان یا دیگر سرویس‌های گوگل دسترسی نمی‌خواهیم.'],
        ['نگه‌داری و اشتراک‌گذاری', 'شناسهٔ حساب گوگل، نشانی ایمیل و نام نمایشی تا زمانی که حساب شما فعال است در پایگاه دادهٔ حساب‌های کانژه نگه‌داری می‌شوند. توکن موقت گوگل فقط برای دریافت نمایه استفاده می‌شود و به‌عنوان اطلاعات ورود ذخیره نمی‌شود. اطلاعات حساب گوگل فروخته نمی‌شود و برای تبلیغات هدفمند به کار نمی‌رود. ارائه‌دهندگان زیرساخت ممکن است برای میزبانی و اجرای کانژه داده‌های لازم را پردازش کنند و در صورت الزام قانونی، اطلاعات افشا می‌شود.'],
        ['انتخاب‌های شما', 'هر زمان بخواهید می‌توانید استفاده از ورود با گوگل را متوقف کنید. برای درخواست حذف داده‌های حساب، از صفحهٔ امنیت حساب اقدام کنید یا به نشانی ahmadakd420@gmail.com پیام بدهید. حساب‌های قدیمی کانژه که با رمز ساخته شده‌اند، خودکار به حساب گوگل هم‌نشانی با همان ایمیل وصل نمی‌شوند.'],
        ['تماس', 'برای پرسش دربارهٔ این سیاست یا داده‌های ورود با گوگل، به نشانی ahmadakd420@gmail.com پیام بدهید.'],
      ];

  return (
    <main id="main" className="jm-page" style={{ maxWidth: 760, margin: '32px auto 110px', padding: '0 20px' }}>
      <article style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 24, lineHeight: 1.9 }}>
        <Link href="/" style={{ color: 'var(--accent-text)' }}>{english ? 'Kanzhe Radio' : 'رادیو کانژه'}</Link>
        <h1 style={{ marginBlock: 16, fontSize: 28 }}>{title}</h1>
        {paragraphs.map(([heading, body]) => (
          <section key={heading} style={{ marginBlockStart: 20 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>{heading}</h2>
            <p style={{ marginBlock: '8px 0', color: 'var(--fg)' }}>{body}</p>
          </section>
        ))}
      </article>
    </main>
  );
}
