/** Login / register form, also used compactly inside the main shell. */
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from './ui/Icon';
import { StatusBar } from 'expo-status-bar';
import { apiUrl } from './config';
import { createOAuthPkce } from './oauth-pkce';
import { useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { PressableScale } from './ui';
import { FONT, RADIUS, SPACE, TYPE, safeTopInset, typeStyle } from './ui/tokens';

export interface AuthScreenProps {
  busy: boolean;
  msg: string;
  compact?: boolean;
  /** Password already verified; the account has 2FA on and this is step two. */
  needsTotp?: boolean;
  onCancelTotp?: () => void;
  /** SMS one-time-code sign-in succeeded: hand the session to the shell. */
  onPhoneAuthed?: (token: string, user: { id: string; displayName: string; email?: string }) => Promise<void> | void;
  onSubmit: (
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ) => void;
}

export function AuthScreen({ busy, msg, onSubmit, compact = false, needsTotp = false, onCancelTotp, onPhoneAuthed }: AuthScreenProps) {
  const { lang, rowDir, alignStart, m } = useAppLang();
  const { theme, mode } = useAppTheme();
  const [modeTab, setModeTab] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [localErr, setLocalErr] = useState('');
  const [providers, setProviders] = useState<{ google: boolean; telegram: boolean; telegramBotUsername: string | null; sms: boolean }>({
    google: false,
    telegram: false,
    telegramBotUsername: null,
    sms: false,
  });
  const [providerHint, setProviderHint] = useState('');
  // Password recovery: `'email'` asks for a code, `'code'` spends it.
  const [resetStage, setResetStage] = useState<'email' | 'code' | null>(null);
  const [resetCode, setResetCode] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetErr, setResetErr] = useState('');
  const [resetHint, setResetHint] = useState('');
  // SMS one-time-code sign-in (IPPanel): ask the number → spend the code →
  // a number without an account finishes registration on the third step.
  const [phoneStage, setPhoneStage] = useState<'phone' | 'code' | 'complete' | null>(null);
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [phoneTicket, setPhoneTicket] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneErr, setPhoneErr] = useState('');

  useEffect(() => {
    void fetch(apiUrl('/api/v1/auth/providers'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { google?: boolean; telegram?: boolean; telegramBotUsername?: string | null; sms?: boolean } | null) => {
        if (d) {
          setProviders({
            google: Boolean(d.google),
            telegram: Boolean(d.telegram),
            telegramBotUsername: d.telegramBotUsername ?? null,
            sms: Boolean(d.sms),
          });
        }
      })
      .catch(() => {});
  }, []);

  const loginLabel = lang === 'fa' ? 'ورود' : 'Sign in';
  const registerLabel = lang === 'fa' ? 'ساخت حساب' : 'Create account';
  const submitLabel = needsTotp
    ? (lang === 'fa' ? 'تایید کد' : 'Verify code')
    : modeTab === 'login' ? loginLabel : registerLabel;

  function handleSubmit() {
    setLocalErr('');
    if (needsTotp) {
      if (totpCode.trim().length < 6) {
        setLocalErr(lang === 'fa' ? 'کد ۶ رقمی احراز هویت را وارد کنید' : 'Enter your 6-digit authentication code');
        return;
      }
      onSubmit('login', email, password, displayName, username, totpCode.trim());
      return;
    }
    if (modeTab === 'register' && !displayName.trim()) {
      setLocalErr(lang === 'fa' ? 'نام نمایشی را وارد کنید' : 'Enter a display name');
      return;
    }
    if (!email.trim() || !password) {
      setLocalErr(lang === 'fa' ? 'ایمیل/نام کاربری و رمز عبور الزامی است' : 'Email/username and password are required');
      return;
    }
    onSubmit(modeTab, email.trim(), password, displayName.trim(), username.trim() || undefined);
  }

  /** Recovery step 1: ask for a code — the Telegram bot delivers it. */
  async function requestReset() {
    const address = email.trim();
    if (!address) {
      setResetErr(lang === 'fa' ? 'ایمیل حساب را وارد کنید' : 'Enter the account email');
      return;
    }
    setResetErr('');
    setResetBusy(true);
    try {
      const r = await fetch(apiUrl('/api/v1/auth/forgot'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address }),
      });
      if (!r.ok) {
        setResetErr(lang === 'fa' ? 'ارسال کد ممکن نشد؛ دوباره تلاش کنید.' : 'Could not request a code. Try again.');
        return;
      }
      setResetStage('code');
      setResetHint(lang === 'fa'
        ? 'اگر این ایمیل ثبت شده و به ربات تلگرام وصل باشد، کد بازیابی به چت شما فرستاده شد.'
        : 'If that email is registered and linked to the bot, the code is on its way to your chat.');
    } catch {
      setResetErr(lang === 'fa' ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setResetBusy(false);
    }
  }

  /**
   * Recovery step 2: spend the code. A successful reset signs every session out
   * server-side, so signing in with the fresh password here is the only way back
   * in — and the only proof the user gets that it worked.
   */
  async function confirmReset() {
    if (resetPassword.length < 8) {
      setResetErr(lang === 'fa' ? 'رمز جدید باید حداقل ۸ نویسه باشد' : 'The new password needs at least 8 characters');
      return;
    }
    setResetErr('');
    setResetBusy(true);
    try {
      const r = await fetch(apiUrl('/api/v1/auth/reset'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), code: resetCode.trim(), password: resetPassword }),
      });
      if (!r.ok) {
        const d = (await r.json().catch(() => null)) as { error?: string } | null;
        setResetErr(d?.error ?? (lang === 'fa' ? 'کد بازیابی پذیرفته نشد.' : 'The recovery code was refused.'));
        return;
      }
      setResetStage(null);
      setResetHint('');
      onSubmit('login', email.trim(), resetPassword, '');
    } catch {
      setResetErr(lang === 'fa' ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setResetBusy(false);
    }
  }

  /** SMS step 1: ask the API to text a code to this number. */
  async function requestPhoneCode() {
    const value = phone.trim();
    if (!value) {
      setPhoneErr(lang === 'fa' ? 'شماره موبایل را وارد کنید' : 'Enter your mobile number');
      return;
    }
    setPhoneErr('');
    setPhoneBusy(true);
    try {
      const res = await fetch(apiUrl('/api/v1/auth/phone/request'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: value }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setPhoneErr(data?.error ?? (lang === 'fa' ? 'ارسال کد ممکن نشد؛ دوباره تلاش کنید.' : 'Could not send the code. Try again.'));
        return;
      }
      setSmsCode('');
      setPhoneStage('code');
    } catch {
      setPhoneErr(lang === 'fa' ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setPhoneBusy(false);
    }
  }

  /** SMS step 2: a known number signs in; a new one gets a registration ticket. */
  async function verifyPhoneCode() {
    if (smsCode.trim().length < 4) {
      setPhoneErr(lang === 'fa' ? 'کد تایید را وارد کنید' : 'Enter the verification code');
      return;
    }
    setPhoneErr('');
    setPhoneBusy(true);
    try {
      const res = await fetch(apiUrl('/api/v1/auth/phone/verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim(), code: smsCode.trim() }),
      });
      const data = (await res.json().catch(() => null)) as {
        token?: string;
        user?: { id: string; displayName: string; email?: string };
        needsRegistration?: boolean;
        registerTicket?: string;
        error?: string;
      } | null;
      if (!res.ok || !data) {
        setPhoneErr(data?.error ?? (lang === 'fa' ? 'کد تایید پذیرفته نشد.' : 'The code was refused.'));
        return;
      }
      if (data.token && data.user) {
        await onPhoneAuthed?.(data.token, data.user);
        setPhoneStage(null);
        return;
      }
      if (data.needsRegistration && data.registerTicket) {
        setPhoneTicket(data.registerTicket);
        setPhoneStage('complete');
      }
    } catch {
      setPhoneErr(lang === 'fa' ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setPhoneBusy(false);
    }
  }

  /** SMS step 3: the verified number becomes the new account's verified phone. */
  async function completePhoneRegister() {
    if (!displayName.trim() || !email.trim() || password.length < 8) {
      setPhoneErr(lang === 'fa'
        ? 'نام نمایشی، ایمیل و رمز حداقل ۸ نویسه لازم است.'
        : 'Display name, email and a password of at least 8 characters are required.');
      return;
    }
    setPhoneErr('');
    setPhoneBusy(true);
    try {
      const res = await fetch(apiUrl('/api/v1/auth/phone/register'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          registerTicket: phoneTicket,
          displayName: displayName.trim(),
          email: email.trim(),
          password,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        token?: string;
        user?: { id: string; displayName: string; email?: string };
        error?: string;
      } | null;
      if (!res.ok || !data?.token || !data.user) {
        setPhoneErr(data?.error ?? (lang === 'fa' ? 'ساخت حساب ممکن نشد.' : 'Could not create the account.'));
        return;
      }
      await onPhoneAuthed?.(data.token, data.user);
      setPhoneStage(null);
    } catch {
      setPhoneErr(lang === 'fa' ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setPhoneBusy(false);
    }
  }

  const fieldStyle = {
    backgroundColor: theme.surfaceElevated,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: RADIUS.sm,
    color: theme.fg,
    fontFamily: FONT.regular,
    fontSize: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    textAlign: alignStart,
  } as const;

  const shownError = localErr || msg;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{
        flex: compact ? 0 : 1,
        backgroundColor: compact ? 'transparent' : theme.bg,
        paddingTop: compact ? 0 : safeTopInset(20),
        paddingHorizontal: compact ? 0 : SPACE.xl,
        gap: SPACE.md,
      }}
    >
      {!compact && <StatusBar style={mode === 'light' ? 'dark' : 'light'} />}

      {!compact && (
        <View style={{ alignItems: 'center', gap: SPACE.xs, marginBottom: SPACE.sm }}>
          <LinearGradient
            colors={[theme.accent, theme.accentSoft]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ width: 64, height: 64, borderRadius: RADIUS.lg, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="musical-notes" size={30} color={theme.onAccent} />
          </LinearGradient>
          <Text style={[typeStyle(TYPE.display), { color: theme.fg, textAlign: 'center', marginTop: SPACE.xs }]}>
            {m.brand}
          </Text>
        </View>
      )}

      <View
        style={{
          backgroundColor: theme.card,
          borderRadius: RADIUS.lg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.border,
          padding: SPACE.lg,
          gap: SPACE.md,
        }}
      >
        {phoneStage ? (
          <>
            <Text style={[typeStyle(TYPE.heading), { color: theme.fg, textAlign: alignStart }]}>
              {lang === 'fa' ? 'ورود با پیامک' : 'Sign in with SMS'}
            </Text>
            {phoneStage === 'phone' ? (
              <>
                <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
                  {lang === 'fa' ? 'شماره موبایلت را بنویس تا کد تایید پیامک شود.' : 'Enter your mobile number and we will text a code.'}
                </Text>
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'شماره موبایل' : 'Mobile number'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? '۰۹۱۲۳۴۵۶۷۸۹' : '09xxxxxxxxx'}
                  placeholderTextColor={theme.placeholder}
                  keyboardType="phone-pad"
                  value={phone}
                  onChangeText={setPhone}
                  onSubmitEditing={() => void requestPhoneCode()}
                />
              </>
            ) : phoneStage === 'code' ? (
              <>
                <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
                  {lang === 'fa' ? `کد ۶ رقمی به ${phone} پیامک شد.` : `We texted a 6-digit code to ${phone}.`}
                </Text>
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'کد تایید پیامکی' : 'SMS verification code'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? 'کد ۶ رقمی' : '6-digit code'}
                  placeholderTextColor={theme.placeholder}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={smsCode}
                  onChangeText={setSmsCode}
                  onSubmitEditing={() => void verifyPhoneCode()}
                />
              </>
            ) : (
              <>
                <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
                  {lang === 'fa'
                    ? 'شماره تایید شد. برای تکمیل ثبت‌نام، نام نمایشی، ایمیل و رمز را وارد کن.'
                    : 'Number verified. Add a display name, email and password to finish your account.'}
                </Text>
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'نام نمایشی' : 'Display name'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? 'نام نمایشی' : 'Display name'}
                  placeholderTextColor={theme.placeholder}
                  value={displayName}
                  onChangeText={setDisplayName}
                />
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'ایمیل' : 'Email'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? 'ایمیل' : 'Email'}
                  placeholderTextColor={theme.placeholder}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  value={email}
                  onChangeText={setEmail}
                />
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'رمز عبور' : 'Password'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? 'رمز عبور' : 'Password'}
                  placeholderTextColor={theme.placeholder}
                  secureTextEntry
                  value={password}
                  onChangeText={setPassword}
                />
              </>
            )}
            {phoneErr ? (
              <Text style={[typeStyle(TYPE.caption), { color: theme.danger, textAlign: alignStart }]}>{phoneErr}</Text>
            ) : null}
            <PressableScale
              disabled={phoneBusy}
              accessibilityLabel={phoneStage === 'phone'
                ? (lang === 'fa' ? 'ارسال کد تایید' : 'Send the verification code')
                : phoneStage === 'code'
                  ? (lang === 'fa' ? 'تایید و ورود' : 'Verify and sign in')
                  : (lang === 'fa' ? 'ساخت حساب' : 'Create account')}
              onPress={() => void (phoneStage === 'phone' ? requestPhoneCode() : phoneStage === 'code' ? verifyPhoneCode() : completePhoneRegister())}
              style={{
                backgroundColor: theme.accent,
                borderRadius: RADIUS.sm,
                paddingVertical: 13,
                alignItems: 'center',
                justifyContent: 'center',
                flexDirection: rowDir,
                gap: 8,
                opacity: phoneBusy ? 0.65 : 1,
              }}
            >
              {phoneBusy ? <ActivityIndicator size="small" color={theme.onAccent} /> : null}
              <Text style={{ fontFamily: FONT.bold, fontSize: 14.5, color: theme.onAccent }}>
                {phoneStage === 'phone'
                  ? (lang === 'fa' ? 'ارسال کد تایید' : 'Send the verification code')
                  : phoneStage === 'code'
                    ? (lang === 'fa' ? 'تایید و ورود' : 'Verify and sign in')
                    : (lang === 'fa' ? 'ساخت حساب' : 'Create account')}
              </Text>
            </PressableScale>
            <Pressable
              onPress={() => {
                setPhoneErr('');
                if (phoneStage === 'code') { setPhoneStage('phone'); setSmsCode(''); } else { setPhoneStage(null); }
              }}
              style={{ alignItems: 'center', paddingTop: 4 }}
            >
              <Text style={{ color: theme.accent, fontFamily: FONT.medium, fontSize: 13 }}>
                {phoneStage === 'code'
                  ? (lang === 'fa' ? 'تغییر شماره' : 'Change number')
                  : (lang === 'fa' ? 'بازگشت به ورود' : 'Back to sign in')}
              </Text>
            </Pressable>
          </>
        ) : resetStage ? (
          <>
            <Text style={[typeStyle(TYPE.heading), { color: theme.fg, textAlign: alignStart }]}>
              {lang === 'fa' ? 'بازیابی رمز عبور' : 'Password recovery'}
            </Text>
            <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
              {resetStage === 'email'
                ? (lang === 'fa'
                  ? 'ایمیل حساب را بنویسید. اگر حساب به ربات تلگرام وصل باشد، کد بازیابی در همان چت می‌آید.'
                  : 'Enter the account email. If it is linked to the Telegram bot, the code arrives in that chat.')
                : (lang === 'fa'
                  ? 'کد بازیابی و رمز جدید را وارد کنید.'
                  : 'Enter the recovery code and the new password.')}
            </Text>

            {resetStage === 'email' ? (
              <TextInput
                accessibilityLabel={lang === 'fa' ? 'ایمیل حساب' : 'Account email'}
                style={fieldStyle}
                placeholder={lang === 'fa' ? 'ایمیل' : 'Email'}
                placeholderTextColor={theme.placeholder}
                autoCapitalize="none"
                keyboardType="email-address"
                value={email}
                onChangeText={setEmail}
                onSubmitEditing={() => void requestReset()}
              />
            ) : (
              <>
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'کد بازیابی' : 'Recovery code'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? 'کد بازیابی' : 'Recovery code'}
                  placeholderTextColor={theme.placeholder}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  maxLength={12}
                  value={resetCode}
                  onChangeText={setResetCode}
                />
                <TextInput
                  accessibilityLabel={lang === 'fa' ? 'رمز جدید' : 'New password'}
                  style={fieldStyle}
                  placeholder={lang === 'fa' ? 'رمز جدید' : 'New password'}
                  placeholderTextColor={theme.placeholder}
                  secureTextEntry
                  value={resetPassword}
                  onChangeText={setResetPassword}
                  onSubmitEditing={() => void confirmReset()}
                />
              </>
            )}

            {resetHint ? (
              <Text style={[typeStyle(TYPE.caption), { color: theme.accent, textAlign: alignStart }]}>{resetHint}</Text>
            ) : null}
            {resetErr ? (
              <Text style={[typeStyle(TYPE.caption), { color: theme.danger, textAlign: alignStart }]}>{resetErr}</Text>
            ) : null}

            <PressableScale
              disabled={resetBusy}
              accessibilityLabel={resetStage === 'email'
                ? (lang === 'fa' ? 'ارسال کد بازیابی' : 'Send the recovery code')
                : (lang === 'fa' ? 'تغییر رمز و ورود' : 'Change the password and sign in')}
              onPress={() => void (resetStage === 'email' ? requestReset() : confirmReset())}
              style={{
                backgroundColor: theme.accent,
                borderRadius: RADIUS.sm,
                paddingVertical: 13,
                alignItems: 'center',
                justifyContent: 'center',
                flexDirection: rowDir,
                gap: 8,
                opacity: resetBusy ? 0.65 : 1,
              }}
            >
              {resetBusy ? <ActivityIndicator size="small" color={theme.onAccent} /> : null}
              <Text style={{ fontFamily: FONT.bold, fontSize: 14.5, color: theme.onAccent }}>
                {resetStage === 'email'
                  ? (lang === 'fa' ? 'ارسال کد بازیابی' : 'Send the recovery code')
                  : (lang === 'fa' ? 'تغییر رمز و ورود' : 'Change the password and sign in')}
              </Text>
            </PressableScale>

            <Pressable
              onPress={() => { setResetStage(null); setResetErr(''); setResetHint(''); }}
              style={{ alignItems: 'center', paddingTop: 4 }}
            >
              <Text style={{ color: theme.accent, fontFamily: FONT.medium, fontSize: 13 }}>
                {lang === 'fa' ? 'بازگشت به ورود' : 'Back to sign in'}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
        {!needsTotp ? (
          <View
            style={{
              flexDirection: rowDir,
              backgroundColor: theme.surfaceElevated,
              borderRadius: RADIUS.sm,
              padding: 4,
              gap: 4,
            }}
          >
            {(['login', 'register'] as const).map((tab) => {
              const active = modeTab === tab;
              return (
                <Pressable
                  key={tab}
                  onPress={() => { setModeTab(tab); setLocalErr(''); }}
                  style={{
                    flex: 1,
                    paddingVertical: 9,
                    borderRadius: RADIUS.xs,
                    backgroundColor: active ? theme.accent : 'transparent',
                    alignItems: 'center',
                  }}
                >
                  <Text
                    style={{
                      fontFamily: active ? FONT.bold : FONT.medium,
                      fontSize: 13,
                      color: active ? theme.onAccent : theme.muted,
                    }}
                  >
                    {tab === 'login' ? loginLabel : registerLabel}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <Text style={[typeStyle(TYPE.heading), { color: theme.fg, textAlign: alignStart }]}>
            {lang === 'fa' ? 'کد تایید دو مرحله‌ای' : 'Two-factor verification'}
          </Text>
        )}

        {modeTab === 'register' && !needsTotp && (
          <>
            <TextInput
              accessibilityLabel={lang === 'fa' ? 'نام نمایشی' : 'Display name'}
              style={fieldStyle}
              placeholder={lang === 'fa' ? 'نام نمایشی' : 'Display name'}
              placeholderTextColor={theme.placeholder}
              value={displayName}
              onChangeText={setDisplayName}
            />
            <TextInput
              accessibilityLabel={lang === 'fa' ? 'نام کاربری (اختیاری)' : 'Username (optional)'}
              style={fieldStyle}
              placeholder={lang === 'fa' ? 'نام کاربری انگلیسی (اختیاری)' : 'Username (optional)'}
              placeholderTextColor={theme.placeholder}
              autoCapitalize="none"
              value={username}
              onChangeText={setUsername}
            />
          </>
        )}

        {!needsTotp ? (
          <>
            <TextInput
              accessibilityLabel={modeTab === 'login' ? (lang === 'fa' ? 'ایمیل یا نام کاربری' : 'Email or Username') : (lang === 'fa' ? 'ایمیل' : 'Email')}
              style={fieldStyle}
              placeholder={modeTab === 'login' ? (lang === 'fa' ? 'ایمیل یا نام کاربری' : 'Email or Username') : (lang === 'fa' ? 'ایمیل' : 'Email')}
              placeholderTextColor={theme.placeholder}
              autoCapitalize="none"
              keyboardType="email-address"
              value={email}
              onChangeText={setEmail}
            />
            <View
              style={[
                fieldStyle,
                { flexDirection: rowDir, alignItems: 'center', paddingVertical: 0, gap: 8 },
              ]}
            >
              <TextInput
                accessibilityLabel={lang === 'fa' ? 'رمز عبور' : 'Password'}
                style={{
                  flex: 1,
                  color: theme.fg,
                  fontFamily: FONT.regular,
                  fontSize: 14,
                  paddingVertical: 12,
                  textAlign: alignStart,
                }}
                placeholder={lang === 'fa' ? 'رمز عبور' : 'Password'}
                placeholderTextColor={theme.placeholder}
                secureTextEntry={!showPass}
                value={password}
                onChangeText={setPassword}
                onSubmitEditing={handleSubmit}
              />
              <Pressable
                onPress={() => setShowPass((v) => !v)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={
                  lang === 'fa'
                    ? (showPass ? 'پنهان کردن رمز عبور' : 'نمایش رمز عبور')
                    : (showPass ? 'Hide password' : 'Show password')
                }
              >
                <Ionicons name={showPass ? 'eye-off-outline' : 'eye-outline'} size={19} color={theme.muted} />
              </Pressable>
            </View>
          </>
        ) : (
          <TextInput
            accessibilityLabel={lang === 'fa' ? 'کد تایید ۶ رقمی' : '6-digit code'}
            style={fieldStyle}
            placeholder={lang === 'fa' ? 'کد تایید ۶ رقمی' : '6-digit code'}
            placeholderTextColor={theme.placeholder}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            maxLength={8}
            value={totpCode}
            onChangeText={setTotpCode}
          />
        )}

        {shownError ? (
          <Text style={[typeStyle(TYPE.caption), { color: theme.danger, textAlign: alignStart }]}>{shownError}</Text>
        ) : null}
        {providerHint ? (
          <Text style={[typeStyle(TYPE.caption), { color: theme.accent, textAlign: alignStart }]}>{providerHint}</Text>
        ) : null}

        <PressableScale
          disabled={busy}
          accessibilityLabel={submitLabel}
          onPress={handleSubmit}
          style={{
            backgroundColor: theme.accent,
            borderRadius: RADIUS.sm,
            paddingVertical: 13,
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: rowDir,
            gap: 8,
            opacity: busy ? 0.65 : 1,
          }}
        >
          {busy ? <ActivityIndicator size="small" color={theme.onAccent} /> : null}
          <Text style={{ fontFamily: FONT.bold, fontSize: 14.5, color: theme.onAccent }}>{submitLabel}</Text>
        </PressableScale>

        {!needsTotp && modeTab === 'login' ? (
          <Pressable
            onPress={() => { setResetStage('email'); setLocalErr(''); setResetHint(''); }}
            style={{ alignItems: 'center', paddingTop: 2 }}
          >
            <Text style={{ color: theme.accent, fontFamily: FONT.medium, fontSize: 13 }}>
              {lang === 'fa' ? 'رمز را فراموش کرده‌اید؟' : 'Forgot your password?'}
            </Text>
          </Pressable>
        ) : null}

        {!needsTotp && providers.sms ? (
          <Pressable
            onPress={() => { setPhoneStage('phone'); setPhoneErr(''); setLocalErr(''); }}
            style={{ alignItems: 'center', paddingTop: 2 }}
          >
            <Text style={{ color: theme.accent, fontFamily: FONT.medium, fontSize: 13 }}>
              {lang === 'fa' ? 'ورود با کد پیامکی' : 'Sign in with an SMS code'}
            </Text>
          </Pressable>
        ) : null}

        {/* Google & Telegram Quick Auth */}
        <View style={{ flexDirection: rowDir, gap: SPACE.sm }}>
          <PressableScale
            onPress={() => {
              if (!providers.google) {
                setProviderHint(lang === 'fa' ? 'کلید Google OAuth در پنل ادمین (بخش تنظیمات) وارد نشده است.' : 'Configure Google OAuth in Admin Settings.');
                return;
              }
              void (async () => {
                try {
                  const challenge = await createOAuthPkce();
                  const qs = new URLSearchParams({ redirect: 'kanzhe://auth', code_challenge: challenge });
                  await Linking.openURL(apiUrl(`/api/v1/auth/oauth/google?${qs.toString()}`));
                } catch {
                  setProviderHint(lang === 'fa' ? 'شروع ورود با گوگل ممکن نشد.' : 'Could not start Google sign-in.');
                }
              })();
            }}
            style={{
              flex: 1,
              flexDirection: rowDir,
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              paddingVertical: 11,
              borderRadius: RADIUS.sm,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surfaceElevated,
            }}
          >
            <Ionicons name="logo-google" size={16} color={theme.fg} />
            <Text style={{ color: theme.fg, fontSize: 12.5, fontFamily: FONT.semi }}>Google</Text>
          </PressableScale>

          <PressableScale
            onPress={() => {
              if (!providers.telegram || !providers.telegramBotUsername) {
                setProviderHint(lang === 'fa' ? 'ربات تلگرام در پنل ادمین (بخش تنظیمات) پیکربندی نشده است.' : 'Configure Telegram Bot in Admin Settings.');
                return;
              }
              void (async () => {
                try {
                  const challenge = await createOAuthPkce();
                  const qs = new URLSearchParams({ redirect: 'mobile', code_challenge: challenge });
                  await Linking.openURL(apiUrl(`/api/v1/auth/telegram/widget?${qs.toString()}`));
                } catch {
                  setProviderHint(lang === 'fa' ? 'شروع ورود با تلگرام ممکن نشد.' : 'Could not start Telegram sign-in.');
                }
              })();
            }}
            style={{
              flex: 1,
              flexDirection: rowDir,
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              paddingVertical: 11,
              borderRadius: RADIUS.sm,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surfaceElevated,
            }}
          >
            <Ionicons name="paper-plane-outline" size={16} color={theme.accent} />
            <Text style={{ color: theme.fg, fontSize: 12.5, fontFamily: FONT.semi }}>Telegram</Text>
          </PressableScale>
        </View>

        {needsTotp && onCancelTotp ? (
          <Pressable onPress={onCancelTotp} style={{ alignItems: 'center', paddingTop: 4 }}>
            <Text style={{ color: theme.accent, fontFamily: FONT.medium, fontSize: 13 }}>
              {lang === 'fa' ? 'بازگشت به ورود' : 'Back to sign in'}
            </Text>
          </Pressable>
        ) : null}
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
