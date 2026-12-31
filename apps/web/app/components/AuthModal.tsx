'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatJalali, toJalali } from '@kanzhe/core';
import { API, api } from '../api';
import { storageSet } from '../storage';
import { clearPrivateServiceWorkerCaches } from '../sw-client';
import { createPkcePair, exchangeOAuthCode } from '../oauth-pkce';
import { faDigits } from './kanzhe-ui';
import { BrandMark } from './Icons';

type AuthMode = 'login' | 'signup';
type AuthMethod = 'password' | 'otp';

interface MeUser {
  displayName: string;
  username?: string | null;
  role: string;
}

interface Providers {
  google: boolean;
  github: boolean;
  sms: boolean;
}

const PW_LABELS = ['', 'ضعیف', 'متوسط', 'خوب', 'قوی'];

function pwStrength(pw: string): number {
  let score = 0;
  if (pw.length >= 6) score++;
  if (pw.length >= 10) score++;
  if ((/[A-Za-z0-9]/.test(pw) && /[^A-Za-z0-9]/.test(pw)) || (/[a-z]/.test(pw) && /[A-Z]/.test(pw))) score++;
  if (/\d/.test(pw) && /[A-Za-z\u0600-\u06FF]/.test(pw)) score++;
  return Math.min(4, score);
}

function isValidUsername(u: string): boolean {
  return /^[a-z][a-z0-9_]{2,19}$/.test((u || '').trim().toLowerCase());
}

export function AuthModal() {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AuthMode>('login');
  const [method, setMethod] = useState<AuthMethod>('password');
  const [providers, setProviders] = useState<Providers>({ google: false, github: false, sms: false });

  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [contact, setContact] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // 2FA (password step two)
  const [totpPending, setTotpPending] = useState<{ identifier: string; password: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');

  // SMS one-time-code flow
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneStage, setPhoneStage] = useState<'phone' | 'code' | 'complete' | null>(null);
  const [phoneTicket, setPhoneTicket] = useState('');
  const [otpSec, setOtpSec] = useState(0);
  const [otpBusy, setOtpBusy] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setError('');
    setBusy(false);
  }, []);

  const resetFlow = useCallback((nextMode?: AuthMode) => {
    if (nextMode) setMode(nextMode);
    setError('');
    setPassword('');
    setShowPw(false);
    setTotpPending(null);
    setTotpCode('');
    setPhoneStage(null);
    setPhoneNumber('');
    setPhoneCode('');
    setPhoneTicket('');
    setBusy(false);
    setOtpBusy(false);
  }, []);

  const applySession = useCallback((token: string, _user: MeUser) => {
    clearPrivateServiceWorkerCaches();
    storageSet('jm_token', token); // also fires jm-auth-changed
    setOpen(false);
    resetFlow();
  }, [resetFlow]);

  // ── OAuth redirect result (PKCE code or legacy token) ────────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const legacyToken = params.get('token');
    if (!code && !legacyToken) return;
    params.delete('code');
    params.delete('token');
    const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', clean);
    if (legacyToken) {
      clearPrivateServiceWorkerCaches();
      storageSet('jm_token', legacyToken);
      return;
    }
    if (code) {
      let verifier = '';
      try {
        verifier = sessionStorage.getItem('jm_oauth_verifier') ?? '';
        sessionStorage.removeItem('jm_oauth_verifier');
      } catch { /* storage blocked */ }
      if (!verifier) {
        setError('ورود با حساب بیرونی کامل نشد. دوباره تلاش کن.');
        setOpen(true);
        return;
      }
      void exchangeOAuthCode(API, code, verifier).then((newToken) => {
        if (!newToken) {
          setError('ورود با حساب بیرونی کامل نشد. دوباره تلاش کن.');
          setOpen(true);
          return;
        }
        clearPrivateServiceWorkerCaches();
        storageSet('jm_token', newToken);
      });
    }
  }, []);

  // ── open events ──────────────────────────────────────────────────────────
  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<{ mode?: AuthMode }>).detail;
      try { sessionStorage.removeItem('jm_auth_open'); } catch { /* blocked */ }
      resetFlow(detail?.mode === 'signup' ? 'signup' : 'login');
      setMethod('password');
      setOpen(true);
    };
    window.addEventListener('jm-auth-open', onOpen);
    try {
      if (sessionStorage.getItem('jm_auth_open') === '1') {
        sessionStorage.removeItem('jm_auth_open');
        resetFlow('login');
        setOpen(true);
      }
    } catch { /* blocked */ }
    return () => window.removeEventListener('jm-auth-open', onOpen);
  }, [resetFlow]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api.get<Providers>('/auth/providers').then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      setProviders({
        google: res.data.google === true,
        github: res.data.github === true,
        sms: res.data.sms === true,
      });
      if (res.data.sms !== true) {
        setMethod((m) => (m === 'otp' ? 'password' : m));
      }
    });
    return () => { cancelled = true; };
  }, [open]);

  // Focus management for the modal: move focus into the dialog on open, keep
  // Tab/Shift+Tab inside it, and hand focus back to the opener on close.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = previous;
    const timer = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const firstField = dialog.querySelector<HTMLElement>('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
      const firstControl = firstField ?? dialog.querySelector<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])');
      firstControl?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      const opener = openerRef.current;
      if (opener && opener.isConnected) opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        close();
        return;
      }
      if (ev.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (!dialog.contains(document.activeElement)) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
        return;
      }
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  // OTP countdown
  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  const startTimer = useCallback(() => {
    stopTimer();
    setOtpSec(59);
    timerRef.current = window.setInterval(() => {
      setOtpSec((s) => {
        if (s <= 1) { stopTimer(); return 0; }
        return s - 1;
      });
    }, 1000);
  }, [stopTimer]);
  useEffect(() => stopTimer, [stopTimer]);

  // ── password / register submit ───────────────────────────────────────────
  async function submitPassword() {
    setError('');
    if (mode === 'login') {
      const identifier = contact.trim();
      if (!identifier || !password) {
        setError('نام کاربری و رمز عبور را وارد کن.');
        return;
      }
      setBusy(true);
      const res = await api.post<{ token: string; user: MeUser }>('/auth/login', { identifier, password });
      setBusy(false);
      if (res.status === 401 && (res.body as { totpRequired?: boolean } | null)?.totpRequired) {
        setTotpPending({ identifier, password });
        setTotpCode('');
        setError(res.error || 'کد تأیید دو مرحله‌ای را وارد کن.');
        return;
      }
      if (!res.ok || !res.data) {
        setError(res.error || 'ورود انجام نشد. دوباره تلاش کن.');
        return;
      }
      applySession(res.data.token, res.data.user);
      return;
    }

    const displayName = name.trim();
    const email = contact.trim();
    if (!displayName || !email || password.length < 8) {
      setError('نام نمایشی، ایمیل و رمز عبور حداقل ۸ نویسه‌ای را کامل کن.');
      return;
    }
    if (username.trim() && !isValidUsername(username)) {
      setError('نام کاربری با حرف کوچک انگلیسی شروع شود و فقط حرف، عدد و _ داشته باشد.');
      return;
    }
    setBusy(true);
    const payload: Record<string, string> = { email, password, displayName };
    if (username.trim()) payload.username = username.trim().toLowerCase();
    const res = await api.post<{ token: string; user: MeUser }>('/auth/register', payload);
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error || 'ثبت‌نام انجام نشد. دوباره تلاش کن.');
      return;
    }
    applySession(res.data.token, res.data.user);
  }

  async function submitTotp() {
    if (!totpPending) return;
    const code = totpCode.trim();
    if (!code) {
      setError('کد تأیید دو مرحله‌ای را وارد کن.');
      return;
    }
    setBusy(true);
    const res = await api.post<{ token: string; user: MeUser }>('/auth/login', {
      identifier: totpPending.identifier,
      password: totpPending.password,
      totpCode: code,
    });
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error || 'کد تأیید نادرست است.');
      return;
    }
    applySession(res.data.token, res.data.user);
  }

  // ── SMS one-time-code ────────────────────────────────────────────────────
  async function requestPhoneCode() {
    const phone = (phoneNumber || contact).trim();
    if (!phone) {
      setError('شماره موبایل را وارد کن.');
      return;
    }
    setError('');
    setOtpBusy(true);
    const res = await api.post<{ ok: boolean }>('/auth/phone/request', { phone });
    setOtpBusy(false);
    if (!res.ok) {
      setError(res.error || 'ارسال کد انجام نشد.');
      return;
    }
    setPhoneNumber(phone);
    setPhoneCode('');
    setPhoneStage('code');
    startTimer();
  }

  async function verifyPhoneCode() {
    const code = phoneCode.trim();
    if (!phoneNumber.trim() || code.length < 4) {
      setError('کد پیامک‌شده را وارد کن.');
      return;
    }
    setError('');
    setOtpBusy(true);
    const res = await api.post<{
      token?: string;
      user?: MeUser;
      needsRegistration?: boolean;
      registerTicket?: string;
    }>('/auth/phone/verify', { phone: phoneNumber.trim(), code });
    setOtpBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error || 'کد واردشده درست نیست.');
      return;
    }
    if (res.data.token && res.data.user) {
      applySession(res.data.token, res.data.user);
      return;
    }
    if (res.data.needsRegistration && res.data.registerTicket) {
      setPhoneTicket(res.data.registerTicket);
      setPhoneStage('complete');
      setError('');
      setPassword('');
    }
  }

  async function completePhoneRegister() {
    const displayName = name.trim();
    const email = contact.trim();
    if (!displayName || !email || password.length < 8) {
      setError('برای تکمیل ثبت‌نام، نام نمایشی، ایمیل و رمز عبور حداقل ۸ نویسه‌ای را وارد کن.');
      return;
    }
    setError('');
    setOtpBusy(true);
    const res = await api.post<{ token: string; user: MeUser }>('/auth/phone/register', {
      registerTicket: phoneTicket,
      displayName,
      email,
      password,
    });
    setOtpBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error || 'ثبت‌نام انجام نشد.');
      return;
    }
    applySession(res.data.token, res.data.user);
  }

  async function startOAuth(provider: 'google' | 'github') {
    setError('');
    try {
      const { verifier, challenge } = await createPkcePair();
      sessionStorage.setItem('jm_oauth_verifier', verifier);
      const qs = new URLSearchParams({ redirect: '/', code_challenge: challenge });
      window.location.href = `${API}/api/v1/auth/oauth/${provider}?${qs.toString()}`;
    } catch {
      setError('اتصال به سرویس ورود برقرار نشد.');
    }
  }

  // ── listener pass preview ────────────────────────────────────────────────
  const serial = useMemo(() => {
    const jy = toJalali(new Date()).jy;
    return `KNZ-${faDigits(jy)}`;
  }, []);
  const joined = useMemo(() => formatJalali(new Date(), { year: false }), []);

  const isSignup = mode === 'signup';
  const displayName = (isSignup ? name : contact).trim() || (isSignup ? 'شنونده جدید' : 'عضو کانژه');
  const handle = username.trim() ? `@${username.trim().toLowerCase()}` : '';
  const sub = isSignup
    ? (handle || contact.trim() || 'آماده ساخت پلی‌لیست‌های اختصاصی')
    : (handle ? `ورود به حساب ${handle}` : 'خوش آمدی؛ دوباره خوش آمدی');
  const avatarChar = (isSignup ? name.trim() : (contact.trim().split('@')[0] || '')).replace('@', '').charAt(0) || 'ک';
  const strength = pwStrength(password);
  const showOAuth = providers.google || providers.github;

  if (!open) return null;

  const passwordForm = (
    <form
      ref={formRef}
      className="auth-fields"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submitPassword();
      }}
    >
      {isSignup && (
        <>
          <div className="afield">
            <label htmlFor="authNameInput">نام نمایشی</label>
            <input
              id="authNameInput"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="مثلاً سارا محمدی"
              autoComplete="name"
            />
          </div>
          <div className="afield">
            <label htmlFor="authUsernameInput">نام کاربری</label>
            <div className="username-wrap">
              <span className="username-prefix">kanzhe.ir/@</span>
              <input
                id="authUsernameInput"
                className="has-prefix"
                type="text"
                dir="ltr"
                value={username}
                onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase())}
                placeholder="sara_music"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
            {username.trim() === '' ? (
              <span className="field-hint">نام کاربری دلخواه، فقط حروف کوچک انگلیسی، عدد و _</span>
            ) : isValidUsername(username) ? (
              <span className="field-hint ok">kanzhe.ir/@{username.toLowerCase()} آزاد است</span>
            ) : (
              <span className="field-hint bad">با حرف کوچک انگلیسی شروع شود و حداقل ۳ نویسه باشد</span>
            )}
          </div>
        </>
      )}

      <div className="afield">
        <label htmlFor="authContactInput">{isSignup ? 'ایمیل' : 'ایمیل یا نام کاربری'}</label>
        <input
          id="authContactInput"
          type="text"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
          placeholder={isSignup ? 'sara@kanzhe.ir' : 'sara@kanzhe.ir یا sara_music'}
          autoComplete={isSignup ? 'email' : 'username'}
          dir="auto"
        />
      </div>

      <div className="afield">
        <label htmlFor="authPwInput">رمز عبور</label>
        <div className="afield-wrap">
          <input
            id="authPwInput"
            className="has-eye"
            type={showPw ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={isSignup ? 'حداقل ۸ نویسه' : 'رمز عبور'}
            autoComplete={isSignup ? 'new-password' : 'current-password'}
          />
          <button
            type="button"
            className="afield-eye"
            onClick={() => setShowPw((v) => !v)}
            aria-label={showPw ? 'پنهان کردن رمز عبور' : 'نمایش رمز عبور'}
          >
            {showPw ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 4.2A10 10 0 0 1 12 4c5.5 0 9.5 4.5 10.5 8a12 12 0 0 1-2.5 4.4M6.6 6.6C4 8.2 2.2 10.5 1.5 12c1 3.5 5 8 10.5 8 1.5 0 2.9-.3 4.2-.9" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                <path d="M1.5 12C2.5 8.5 6.5 4 12 4s9.5 4.5 10.5 8c-1 3.5-5 8-10.5 8s-9.5-4.5-10.5-8Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
        </div>
        {isSignup && (
          <div className="pw-meter">
            <div className={`pw-bars lvl-${strength}`}><i /><i /><i /><i /></div>
            <span className="pw-label">{PW_LABELS[strength] || 'خیلی ضعیف'}</span>
          </div>
        )}
      </div>

      {!isSignup && (
        <div className="auth-meta-row">
          <span>ورود امن با رمز عبور حساب کانژه</span>
        </div>
      )}

      <div className={`auth-err${error ? ' show' : ''}`} role="alert">{error}</div>

      <button type="submit" className="auth-submit" disabled={busy}>
        {busy ? 'لطفاً صبر کن…' : isSignup ? 'ساخت کارت عضویت و ورود' : 'ورود به حساب'}
      </button>

      <div className="auth-foot-note">
        {isSignup
          ? 'با ساخت حساب، پلی‌لیست‌ها و پسندیده‌هایت روی همه دستگاه‌ها همگام می‌شوند.'
          : 'حساب نداری؟ از تب «عضویت جدید» کارت عضویتت را بساز.'}
      </div>
    </form>
  );

  const otpForm = (
    <form
      className="auth-fields"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (phoneStage === 'complete') void completePhoneRegister();
        else if (phoneStage === 'code') void verifyPhoneCode();
        else void requestPhoneCode();
      }}
    >
      {phoneStage === null && (
        <div className="afield">
          <label htmlFor="authPhoneInput">شماره موبایل</label>
          <input
            id="authPhoneInput"
            type="tel"
            dir="ltr"
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            placeholder="09xxxxxxxxx"
            autoComplete="tel"
          />
          <span className="field-hint">کد یک‌بارمصرف به همین شماره پیامک می‌شود.</span>
        </div>
      )}

      {phoneStage === 'code' && (
        <>
          <div className="afield">
            <label htmlFor="authOtpInput">کد پیامک‌شده</label>
            <input
              id="authOtpInput"
              type="text"
              inputMode="numeric"
              dir="ltr"
              value={phoneCode}
              onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="۱۲۳۴۵"
              autoComplete="one-time-code"
            />
            <div className="otp-meta">
              <span>ارسال دوباره: <b className="tnum">{faDigits(String(otpSec).padStart(2, '0'))}</b> ثانیه</span>
              <button
                type="button"
                className="otp-resend"
                disabled={otpSec > 0 || otpBusy}
                onClick={() => void requestPhoneCode()}
              >
                ارسال دوباره
              </button>
            </div>
          </div>
        </>
      )}

      {phoneStage === 'complete' && (
        <>
          <div className="afield">
            <label htmlFor="authSmsName">نام نمایشی</label>
            <input
              id="authSmsName"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="مثلاً سارا محمدی"
              autoComplete="name"
            />
          </div>
          <div className="afield">
            <label htmlFor="authSmsEmail">ایمیل</label>
            <input
              id="authSmsEmail"
              type="email"
              dir="ltr"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="sara@kanzhe.ir"
              autoComplete="email"
            />
          </div>
          <div className="afield">
            <label htmlFor="authSmsPw">رمز عبور</label>
            <input
              id="authSmsPw"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="حداقل ۸ نویسه"
              autoComplete="new-password"
            />
          </div>
        </>
      )}

      <div className={`auth-err${error ? ' show' : ''}`} role="alert">{error}</div>

      <button type="submit" className="auth-submit" disabled={otpBusy}>
        {otpBusy
          ? 'لطفاً صبر کن…'
          : phoneStage === null
            ? 'دریافت کد'
            : phoneStage === 'code'
              ? 'تأیید و ورود'
              : 'تکمیل ثبت‌نام و ورود'}
      </button>

      {phoneStage !== null && (
        <button
          type="button"
          className="otp-resend"
          onClick={() => { setPhoneStage(null); setError(''); setPhoneCode(''); }}
        >
          بازگشت و تغییر شماره
        </button>
      )}
    </form>
  );

  const totpForm = (
    <form
      className="auth-fields"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submitTotp();
      }}
    >
      <div className="afield">
        <label htmlFor="authTotpInput">کد تأیید دو مرحله‌ای</label>
        <input
          id="authTotpInput"
          type="text"
          inputMode="numeric"
          dir="ltr"
          value={totpCode}
          onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
          placeholder="123456"
          autoComplete="one-time-code"
        />
        <span className="field-hint">کد ۶ رقمی از برنامه احراز هویت را وارد کن.</span>
      </div>
      <div className={`auth-err${error ? ' show' : ''}`} role="alert">{error}</div>
      <button type="submit" className="auth-submit" disabled={busy}>
        {busy ? 'لطفاً صبر کن…' : 'تأیید و ورود'}
      </button>
      <button
        type="button"
        className="otp-resend"
        onClick={() => { setTotpPending(null); setTotpCode(''); setError(''); }}
      >
        بازگشت به فرم ورود
      </button>
    </form>
  );

  return (
    <div
      className="auth-backdrop open"
      id="authModal"
      role="dialog"
      aria-modal="true"
      aria-label="ورود و عضویت در کانژه"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="auth-dialog" id="authDialog" ref={dialogRef}>
        <button type="button" className="auth-close" onClick={close} aria-label="بستن">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>

        <aside className="auth-stage" aria-label="پیش‌نمایش کارت شنونده">
          <div className="auth-stage-brand">
            <span className="brand-mark" aria-hidden="true">
              <BrandMark size={19} />
            </span>
            <div>
              <b>رادیو کانژه</b>
              <small>پخش جاری موسیقی فارسی</small>
            </div>
          </div>

          <div className="auth-stage-main">
            <div className="pass-wrap">
              <div className="pass-vinyl" aria-hidden="true" />
              <div className="listener-pass">
                <div className="pass-top">
                  <span>کارت شنونده کانژه</span>
                  <span className="pass-serial tnum">{serial}</span>
                </div>
                <div className="pass-identity">
                  <span className="pass-avatar">{avatarChar}</span>
                  <div>
                    <b>{displayName}</b>
                    <small>{sub}</small>
                  </div>
                </div>
                <div className="pass-genres">
                  <span className="pass-tag empty">سلیقه‌ات را بعداً کامل کن</span>
                </div>
                <div className="pass-foot">
                  <span className="tnum">عضو از {joined}</span>
                  <span className="pass-bars" aria-hidden="true">
                    <i style={{ height: 6 }} /><i style={{ height: 12 }} /><i style={{ height: 8 }} />
                    <i style={{ height: 14 }} /><i style={{ height: 7 }} /><i style={{ height: 10 }} />
                  </span>
                </div>
              </div>
            </div>

            <ul className="auth-perks">
              <li>پلی‌لیست‌های شخصی و پسندیده‌های همگام</li>
              <li>ادامه شنیدن از همان‌جایی که رها کردی</li>
              <li>پیشنهادهای روزانه بر اساس سلیقه تو</li>
            </ul>
          </div>
        </aside>

        <section className="auth-form-col" id="authFormCol">
          <div className="auth-head">
            <h2>{isSignup ? 'ساخت کارت عضویت' : 'ورود به حساب کانژه'}</h2>
            <p>
              {isSignup
                ? 'نام نمایشی و اطلاعات حساب را کامل کن تا کارت عضویتت صادر شود.'
                : 'برای ادامه، وارد حساب خود شو.'}
            </p>
          </div>

          <div className="auth-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={!isSignup}
              className={`auth-tab${!isSignup ? ' active' : ''}`}
              onClick={() => { resetFlow('login'); setMethod('password'); }}
            >
              ورود
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isSignup}
              className={`auth-tab${isSignup ? ' active' : ''}`}
              onClick={() => { resetFlow('signup'); setPhoneStage(null); }}
            >
              عضویت جدید
            </button>
          </div>

          {totpPending ? (
            totpForm
          ) : (
            <>
              {providers.sms && (
                <div className="auth-method-row">
                  <button
                    type="button"
                    className={`auth-method-btn${method === 'password' ? ' active' : ''}`}
                    onClick={() => { setMethod('password'); setError(''); setPhoneStage(null); }}
                  >
                    با رمز عبور
                  </button>
                  <button
                    type="button"
                    className={`auth-method-btn${method === 'otp' ? ' active' : ''}`}
                    onClick={() => { setMethod('otp'); setError(''); setName(''); setContact(''); setPassword(''); }}
                  >
                    کد یک‌بارمصرف
                  </button>
                </div>
              )}

              {method === 'password' || isSignup ? passwordForm : otpForm}

              {showOAuth && (
                <>
                  <div className="auth-meta-row"><span>یا ورود با حساب بیرونی</span></div>
                  <div className="auth-method-row">
                    {providers.google && (
                      <button type="button" className="auth-method-btn" onClick={() => void startOAuth('google')}>
                        گوگل
                      </button>
                    )}
                    {providers.github && (
                      <button type="button" className="auth-method-btn" onClick={() => void startOAuth('github')}>
                        گیت‌هاب
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
