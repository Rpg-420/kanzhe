'use client';

/**
 * Telegram Mini App auto-login.
 *
 * When the site is opened inside Telegram as a Web App, Telegram appends
 * `tgWebAppData` (the initData query string) to the URL hash. We post it to
 * /api/v1/auth/telegram-webapp — the API verifies the HMAC with the bot token
 * and returns a session token for the Telegram account already linked via
 * /linktoken — store it like a normal login (localStorage `jm_token`) and
 * reload once with the hash stripped. Outside Telegram it does nothing.
 */
import { useEffect } from 'react';

export function TelegramAutoLogin() {
  useEffect(() => {
    try {
      if (localStorage.getItem('jm_token')) return;
      if (sessionStorage.getItem('jm_tg_auto') === '1') return;
      const raw = window.location.hash.replace(/^#/, '');
      if (!raw) return;
      const params = new URLSearchParams(raw);
      const initData = params.get('tgWebAppData');
      if (!initData) return;
      sessionStorage.setItem('jm_tg_auto', '1');
      void fetch('/api/v1/auth/telegram-webapp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { ok?: boolean; token?: string } | null) => {
          if (!j?.ok || !j.token) return;
          localStorage.setItem('jm_token', j.token);
          // Strip the Telegram hash (it includes the raw init data) and reload.
          window.location.replace(window.location.pathname + window.location.search);
        })
        .catch(() => undefined);
    } catch {
      /* storage blocked or not in Telegram */
    }
  }, []);
  return null;
}
