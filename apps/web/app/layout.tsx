import type { Metadata } from 'next';
import { Vazirmatn } from 'next/font/google';
import './globals.css';

const vazir = Vazirmatn({ subsets: ['arabic', 'latin'], variable: '--font-vazir' });

export const metadata: Metadata = {
  title: 'جامیو موزیک — پلیر موسیقی حرفهای',
  description: 'پلیر موسیقی متنباز، فارسی-اول، چنددیوایسه: وب، موبایل و دسکتاپ.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fa" dir="rtl">
      <body className={vazir.variable}>
        {children}
        <script dangerouslySetInnerHTML={{ __html: `if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}))}` }} />
      </body>
    </html>
  );
}
