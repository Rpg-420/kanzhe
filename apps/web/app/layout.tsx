import type { Metadata } from 'next';
import { Vazirmatn } from 'next/font/google';
import { DEFAULT_LOCALE, dir, localeTag, t } from '@jamiomusic/core';
import { LocaleProvider } from './i18n';
import './globals.css';

const vazir = Vazirmatn({ subsets: ['arabic', 'latin'], variable: '--font-vazir' });
const LOCALE = DEFAULT_LOCALE;

export const metadata: Metadata = {
  title: 'جامیو موزیک — پلیر موسیقی حرفهای',
  description: 'پلیر موسیقی متنباز، فارسی-اول، چنددیوایسه: وب، موبایل و دسکتاپ.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang={localeTag(LOCALE)} dir={dir(LOCALE)}>
      <body className={vazir.variable}>
        <a href="#main" className="skip-link">{t(LOCALE, 'skipToContent')}</a>
        <LocaleProvider>{children}</LocaleProvider>
        <script dangerouslySetInnerHTML={{ __html: `if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}))}` }} />
      </body>
    </html>
  );
}
