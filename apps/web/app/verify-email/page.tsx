'use client';

/**
 * /verify-email — lands from the verification link sent by the API (mail.ts).
 * Reads `?token=` and POSTs it to /api/v1/auth/verify-email, then shows the
 * result in Persian. No auth required: the token itself is the proof.
 */
import { useEffect, useState } from 'react';

type State = 'working' | 'done' | 'failed';

export default function VerifyEmailPage() {
  const [state, setState] = useState<State>('working');
  const [message, setMessage] = useState('');

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('token') ?? '';
    if (token.length < 16) {
      setState('failed');
      setMessage('لینک تایید معتبر نیست.');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/v1/auth/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (cancelled) return;
        if (res.ok) {
          setState('done');
        } else {
          setState('failed');
          setMessage(data.error ?? 'تایید ایمیل ناموفق بود.');
        }
      } catch {
        if (!cancelled) {
          setState('failed');
          setMessage('خطا در ارتباط با سرور.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main id="main" dir="rtl" style={{ maxWidth: 560, margin: '64px auto', padding: '0 20px' }}>
      <div
        style={{
          background: 'var(--card, #fffdf8)',
          border: '1px solid var(--border, #e3dccd)',
          borderRadius: 12,
          padding: '28px 24px',
        }}
      >
        <div style={{ fontSize: 12, letterSpacing: '.14em', color: 'var(--accent, #8a3b2e)', fontWeight: 700, marginBottom: 8 }}>
          کانژه
        </div>
        <h1 style={{ fontSize: 20, margin: '0 0 12px' }}>تایید ایمیل</h1>
        {state === 'working' && <p style={{ margin: 0, color: 'var(--muted, #6f6a60)' }}>در حال بررسی لینک…</p>}
        {state === 'done' && (
          <>
            <p style={{ margin: '0 0 14px', color: 'var(--fg, #1e1b16)' }}>ایمیل شما با موفقیت تایید شد. ممنون!</p>
            <a href="/" style={{ color: 'var(--accent, #8a3b2e)' }}>
              بازگشت به کانژه
            </a>
          </>
        )}
        {state === 'failed' && (
          <>
            <p style={{ margin: '0 0 14px', color: 'var(--danger-fg, #9b2c1c)' }}>{message}</p>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--muted, #6f6a60)' }}>
              لینک تایید ۲۴ ساعت اعتبار دارد و فقط یک بار قابل استفاده است. می‌توانید از صفحه‌ی حساب، لینک تازه بگیرید.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
