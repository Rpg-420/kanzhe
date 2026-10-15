import { createApiClient } from '@jamiomusic/core';

const api = createApiClient(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001');
const health = await api.health().catch(() => ({ ok: false, version: '', uptimeSeconds: 0 }));

export default function Home() {
  return (
    <main style={{ maxWidth: 720, marginInline: 'auto', padding: '48px 24px' }}>
      <h1 style={{ fontSize: 40, margin: 0 }}>جامیو موزیک</h1>
      <p style={{ color: 'var(--muted)', fontSize: 18 }}>
        پلیر موسیقی متنباز، فارسی-اول، چنددیوایسه — وب، موبایل و دسکتاپ از یک مونوریپو.
      </p>

      <section
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          padding: '16px 20px',
          marginTop: 32,
        }}
      >
        <h2 style={{ fontSize: 18, margin: '0 0 8px' }}>وضعیت سامانه</h2>
        {health.ok ? (
          <p style={{ margin: 0, color: 'var(--accent)' }}>
            متصل به API — نسخه {health.version}، بالا بهمدت {health.uptimeSeconds} ثانیه
          </p>
        ) : (
          <p style={{ margin: 0, color: 'var(--muted)' }}>
            سرور API در دسترس نیست — `npm run dev:api` را در فرد ترمینال اجرا کن
          </p>
        )}
      </section>

      <section style={{ marginTop: 24, color: 'var(--muted)', fontSize: 14 }}>
        <p>فاز ۰ — اسکلت. نقشهی راه و معماری: <a style={{ color: 'var(--accent)' }} href="https://github.com/">docs/ROADMAP.md</a></p>
      </section>
    </main>
  );
}
