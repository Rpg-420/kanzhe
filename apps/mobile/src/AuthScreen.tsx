/** Login / register form, also used compactly inside the main shell. */
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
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
import { inputTextStyle, useAppLang } from './i18n';
import { useAppTheme, type Theme } from './theme';
import { PressableScale } from './ui';
import { FONT, safeTopInset } from './ui/tokens';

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
  const { lang, alignStart } = useAppLang();
  const { theme, mode } = useAppTheme();
  const fa = lang === 'fa';
  const styles = createStyles(theme, alignStart, fa);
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

  const loginLabel = fa ? 'ورود' : 'Sign in';
  const registerLabel = fa ? 'ساخت حساب' : 'Create account';
  const submitLabel = needsTotp
    ? (fa ? 'تایید کد' : 'Verify code')
    : modeTab === 'login' ? loginLabel : registerLabel;

  function handleSubmit() {
    setLocalErr('');
    if (needsTotp) {
      if (totpCode.trim().length < 6) {
        setLocalErr(fa ? 'کد ۶ رقمی احراز هویت را وارد کنید' : 'Enter your 6-digit authentication code');
        return;
      }
      onSubmit('login', email, password, displayName, username, totpCode.trim());
      return;
    }
    if (modeTab === 'register' && !displayName.trim()) {
      setLocalErr(fa ? 'نام نمایشی را وارد کنید' : 'Enter a display name');
      return;
    }
    if (!email.trim() || !password) {
      setLocalErr(fa ? 'ایمیل/نام کاربری و رمز عبور الزامی است' : 'Email/username and password are required');
      return;
    }
    onSubmit(modeTab, email.trim(), password, displayName.trim(), username.trim() || undefined);
  }

  /** Recovery step 1: ask for a code — the Telegram bot delivers it. */
  async function requestReset() {
    const address = email.trim();
    if (!address) {
      setResetErr(fa ? 'ایمیل حساب را وارد کنید' : 'Enter the account email');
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
        setResetErr(fa ? 'ارسال کد ممکن نشد؛ دوباره تلاش کنید.' : 'Could not request a code. Try again.');
        return;
      }
      setResetStage('code');
      setResetHint(fa
        ? 'اگر این ایمیل ثبت شده و به ربات تلگرام وصل باشد، کد بازیابی به چت شما فرستاده شد.'
        : 'If that email is registered and linked to the bot, the code is on its way to your chat.');
    } catch {
      setResetErr(fa ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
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
      setResetErr(fa ? 'رمز جدید باید حداقل ۸ نویسه باشد' : 'The new password needs at least 8 characters');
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
        setResetErr(d?.error ?? (fa ? 'کد بازیابی پذیرفته نشد.' : 'The recovery code was refused.'));
        return;
      }
      setResetStage(null);
      setResetHint('');
      onSubmit('login', email.trim(), resetPassword, '');
    } catch {
      setResetErr(fa ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setResetBusy(false);
    }
  }

  /** SMS step 1: ask the API to text a code to this number. */
  async function requestPhoneCode() {
    const value = phone.trim();
    if (!value) {
      setPhoneErr(fa ? 'شماره موبایل را وارد کنید' : 'Enter your mobile number');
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
        setPhoneErr(data?.error ?? (fa ? 'ارسال کد ممکن نشد؛ دوباره تلاش کنید.' : 'Could not send the code. Try again.'));
        return;
      }
      setSmsCode('');
      setPhoneStage('code');
    } catch {
      setPhoneErr(fa ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setPhoneBusy(false);
    }
  }

  /** SMS step 2: a known number signs in; a new one gets a registration ticket. */
  async function verifyPhoneCode() {
    if (smsCode.trim().length < 4) {
      setPhoneErr(fa ? 'کد تایید را وارد کنید' : 'Enter the verification code');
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
        setPhoneErr(data?.error ?? (fa ? 'کد تایید پذیرفته نشد.' : 'The code was refused.'));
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
      setPhoneErr(fa ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setPhoneBusy(false);
    }
  }

  /** SMS step 3: the verified number becomes the new account's verified phone. */
  async function completePhoneRegister() {
    if (!displayName.trim() || !email.trim() || password.length < 8) {
      setPhoneErr(fa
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
        setPhoneErr(data?.error ?? (fa ? 'ساخت حساب ممکن نشد.' : 'Could not create the account.'));
        return;
      }
      await onPhoneAuthed?.(data.token, data.user);
      setPhoneStage(null);
    } catch {
      setPhoneErr(fa ? 'شبکه در دسترس نیست.' : 'Network unavailable.');
    } finally {
      setPhoneBusy(false);
    }
  }

  const shownError = localErr || msg;

  const form = (
    <View style={compact ? styles.card : styles.formWrap}>
      {phoneStage ? (
        <>
          <Text style={styles.panelTitle}>{fa ? 'ورود با پیامک' : 'Sign in with SMS'}</Text>
          {phoneStage === 'phone' ? (
            <>
              <Text style={styles.panelSub}>{fa ? 'شماره موبایلت را بنویس تا کد تایید پیامک شود.' : 'Enter your mobile number and we will text a code.'}</Text>
              <TextInput
                accessibilityLabel={fa ? 'شماره موبایل' : 'Mobile number'}
                style={styles.inputLtr}
                placeholder={fa ? '۰۹۱۲۳۴۵۶۷۸۹' : '09xxxxxxxxx'}
                placeholderTextColor={theme.placeholder}
                keyboardType="phone-pad"
                value={phone}
                onChangeText={setPhone}
                onSubmitEditing={() => void requestPhoneCode()}
              />
            </>
          ) : phoneStage === 'code' ? (
            <>
              <Text style={styles.panelSub}>{fa ? `کد تایید به ${phone} پیامک شد.` : `We texted the code to ${phone}.`}</Text>
              <TextInput
                accessibilityLabel={fa ? 'کد تایید پیامکی' : 'SMS verification code'}
                style={styles.otpInput}
                placeholder={fa ? 'کد ۶ رقمی' : '6-digit code'}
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
              <Text style={styles.panelSub}>
                {fa
                  ? 'شماره تایید شد. برای تکمیل ثبت‌نام، نام نمایشی، ایمیل و رمز را وارد کن.'
                  : 'Number verified. Add a display name, email and password to finish your account.'}
              </Text>
              <TextInput
                accessibilityLabel={fa ? 'نام نمایشی' : 'Display name'}
                style={styles.input}
                placeholder={fa ? 'نام نمایشی' : 'Display name'}
                placeholderTextColor={theme.placeholder}
                value={displayName}
                onChangeText={setDisplayName}
              />
              <TextInput
                accessibilityLabel={fa ? 'ایمیل' : 'Email'}
                style={styles.inputLtr}
                placeholder={fa ? 'ایمیل' : 'Email'}
                placeholderTextColor={theme.placeholder}
                autoCapitalize="none"
                keyboardType="email-address"
                value={email}
                onChangeText={setEmail}
              />
              <TextInput
                accessibilityLabel={fa ? 'رمز عبور' : 'Password'}
                style={styles.inputLtr}
                placeholder={fa ? 'رمز عبور (حداقل ۸ نویسه)' : 'Password (min 8 chars)'}
                placeholderTextColor={theme.placeholder}
                secureTextEntry
                value={password}
                onChangeText={setPassword}
              />
            </>
          )}
          {phoneErr ? <Text style={styles.err}>{phoneErr}</Text> : null}
          <PressableScale
            disabled={phoneBusy}
            accessibilityLabel={phoneStage === 'phone'
              ? (fa ? 'ارسال کد تایید' : 'Send the verification code')
              : phoneStage === 'code'
                ? (fa ? 'تایید و ورود' : 'Verify and sign in')
                : (fa ? 'ساخت حساب' : 'Create account')}
            onPress={() => void (phoneStage === 'phone' ? requestPhoneCode() : phoneStage === 'code' ? verifyPhoneCode() : completePhoneRegister())}
            style={[styles.primaryBtn, phoneBusy && { opacity: 0.65 }]}
          >
            {phoneBusy ? <ActivityIndicator size="small" color={theme.bg} /> : null}
            <Text style={styles.primaryText}>
              {phoneStage === 'phone'
                ? (fa ? 'ارسال کد تایید' : 'Send the verification code')
                : phoneStage === 'code'
                  ? (fa ? 'تایید و ورود' : 'Verify and sign in')
                  : (fa ? 'ساخت حساب' : 'Create account')}
            </Text>
          </PressableScale>
          <Pressable
            onPress={() => {
              setPhoneErr('');
              if (phoneStage === 'code') { setPhoneStage('phone'); setSmsCode(''); } else { setPhoneStage(null); }
            }}
            style={styles.linkWrap}
          >
            <Text style={styles.linkText}>
              {phoneStage === 'code' ? (fa ? 'تغییر شماره' : 'Change number') : (fa ? 'بازگشت به ورود' : 'Back to sign in')}
            </Text>
          </Pressable>
        </>
      ) : resetStage ? (
        <>
          <Text style={styles.panelTitle}>{fa ? 'بازیابی رمز عبور' : 'Password recovery'}</Text>
          <Text style={styles.panelSub}>
            {resetStage === 'email'
              ? (fa
                ? 'ایمیل حساب را بنویسید. اگر حساب به ربات تلگرام وصل باشد، کد بازیابی در همان چت می‌آید.'
                : 'Enter the account email. If it is linked to the Telegram bot, the code arrives in that chat.')
              : (fa
                ? 'کد بازیابی و رمز جدید را وارد کنید.'
                : 'Enter the recovery code and the new password.')}
          </Text>

          {resetStage === 'email' ? (
            <TextInput
              accessibilityLabel={fa ? 'ایمیل حساب' : 'Account email'}
              style={styles.inputLtr}
              placeholder={fa ? 'ایمیل' : 'Email'}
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
                accessibilityLabel={fa ? 'کد بازیابی' : 'Recovery code'}
                style={styles.otpInput}
                placeholder={fa ? 'کد بازیابی' : 'Recovery code'}
                placeholderTextColor={theme.placeholder}
                keyboardType="number-pad"
                autoComplete="one-time-code"
                maxLength={12}
                value={resetCode}
                onChangeText={setResetCode}
              />
              <TextInput
                accessibilityLabel={fa ? 'رمز جدید' : 'New password'}
                style={styles.inputLtr}
                placeholder={fa ? 'رمز جدید (حداقل ۸ نویسه)' : 'New password (min 8 chars)'}
                placeholderTextColor={theme.placeholder}
                secureTextEntry
                value={resetPassword}
                onChangeText={setResetPassword}
                onSubmitEditing={() => void confirmReset()}
              />
            </>
          )}

          {resetHint ? <Text style={styles.hint}>{resetHint}</Text> : null}
          {resetErr ? <Text style={styles.err}>{resetErr}</Text> : null}

          <PressableScale
            disabled={resetBusy}
            accessibilityLabel={resetStage === 'email'
              ? (fa ? 'ارسال کد بازیابی' : 'Send the recovery code')
              : (fa ? 'تغییر رمز و ورود' : 'Change the password and sign in')}
            onPress={() => void (resetStage === 'email' ? requestReset() : confirmReset())}
            style={[styles.primaryBtn, resetBusy && { opacity: 0.65 }]}
          >
            {resetBusy ? <ActivityIndicator size="small" color={theme.bg} /> : null}
            <Text style={styles.primaryText}>
              {resetStage === 'email'
                ? (fa ? 'ارسال کد بازیابی' : 'Send the recovery code')
                : (fa ? 'تغییر رمز و ورود' : 'Change the password and sign in')}
            </Text>
          </PressableScale>

          <Pressable
            onPress={() => { setResetStage(null); setResetErr(''); setResetHint(''); }}
            style={styles.linkWrap}
          >
            <Text style={styles.linkText}>{fa ? 'بازگشت به ورود' : 'Back to sign in'}</Text>
          </Pressable>
        </>
      ) : (
        <>
          {!needsTotp ? (
            <View style={styles.seg} accessibilityRole="tablist">
              {(['login', 'register'] as const).map((tab) => {
                const active = modeTab === tab;
                return (
                  <Pressable
                    key={tab}
                    onPress={() => { setModeTab(tab); setLocalErr(''); }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    style={[styles.segBtn, active && styles.segBtnOn]}
                  >
                    <Text style={[styles.segText, active && styles.segTextOn]}>
                      {tab === 'login' ? loginLabel : registerLabel}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Text style={styles.panelTitle}>{fa ? 'کد تایید دو مرحله‌ای' : 'Two-factor verification'}</Text>
          )}

          {modeTab === 'register' && !needsTotp ? (
            <>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>{fa ? 'نام نمایشی' : 'Display name'}</Text>
                <TextInput
                  accessibilityLabel={fa ? 'نام نمایشی' : 'Display name'}
                  style={styles.input}
                  placeholder={fa ? 'نام نمایشی' : 'Display name'}
                  placeholderTextColor={theme.placeholder}
                  value={displayName}
                  onChangeText={setDisplayName}
                />
              </View>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>{fa ? 'نام کاربری (اختیاری)' : 'Username (optional)'}</Text>
                <TextInput
                  accessibilityLabel={fa ? 'نام کاربری (اختیاری)' : 'Username (optional)'}
                  style={styles.inputLtr}
                  placeholder={fa ? 'نام کاربری انگلیسی (اختیاری)' : 'Username (optional)'}
                  placeholderTextColor={theme.placeholder}
                  autoCapitalize="none"
                  value={username}
                  onChangeText={setUsername}
                />
              </View>
            </>
          ) : null}

          {!needsTotp ? (
            <>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>
                  {modeTab === 'login' ? (fa ? 'ایمیل یا نام کاربری' : 'Email or username') : (fa ? 'ایمیل' : 'Email')}
                </Text>
                <TextInput
                  accessibilityLabel={modeTab === 'login' ? (fa ? 'ایمیل یا نام کاربری' : 'Email or Username') : (fa ? 'ایمیل' : 'Email')}
                  style={styles.inputLtr}
                  placeholder={fa ? 'name@example.com' : 'name@example.com'}
                  placeholderTextColor={theme.placeholder}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  value={email}
                  onChangeText={setEmail}
                />
              </View>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>{fa ? 'رمز عبور' : 'Password'}</Text>
                <View style={styles.passWrap}>
                  <TextInput
                    accessibilityLabel={fa ? 'رمز عبور' : 'Password'}
                    style={styles.passInput}
                    placeholder="••••••••"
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
                      fa
                        ? (showPass ? 'پنهان کردن رمز عبور' : 'نمایش رمز عبور')
                        : (showPass ? 'Hide password' : 'Show password')
                    }
                    style={styles.eyeBtn}
                  >
                    <Ionicons name={showPass ? 'eye-off-outline' : 'eye-outline'} size={18} color={theme.muted} />
                  </Pressable>
                </View>
              </View>
            </>
          ) : (
            <TextInput
              accessibilityLabel={fa ? 'کد تایید ۶ رقمی' : '6-digit code'}
              style={styles.otpInput}
              placeholder={fa ? 'کد ۶ رقمی' : '6-digit code'}
              placeholderTextColor={theme.placeholder}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              maxLength={8}
              value={totpCode}
              onChangeText={setTotpCode}
            />
          )}

          {shownError ? <Text style={styles.err}>{shownError}</Text> : null}
          {providerHint ? <Text style={styles.hint}>{providerHint}</Text> : null}

          <PressableScale
            disabled={busy}
            accessibilityLabel={submitLabel}
            onPress={handleSubmit}
            style={[styles.primaryBtn, busy && { opacity: 0.65 }]}
          >
            {busy ? <ActivityIndicator size="small" color={theme.bg} /> : null}
            <Ionicons name={needsTotp ? 'checkmark' : 'log-in-outline'} size={16} color={theme.bg} />
            <Text style={styles.primaryText}>{submitLabel}</Text>
          </PressableScale>

          {!needsTotp && modeTab === 'login' ? (
            <Pressable
              onPress={() => { setResetStage('email'); setLocalErr(''); setResetHint(''); }}
              style={styles.linkWrap}
            >
              <Text style={styles.linkText}>{fa ? 'رمز را فراموش کرده‌اید؟' : 'Forgot your password?'}</Text>
            </Pressable>
          ) : null}

          {!needsTotp && providers.sms ? (
            <Pressable
              onPress={() => { setPhoneStage('phone'); setPhoneErr(''); setLocalErr(''); }}
              accessibilityRole="button"
              accessibilityLabel={fa ? 'ورود با کد پیامکی' : 'Sign in with an SMS code'}
              style={styles.ghostBtn}
            >
              <Ionicons name="phone-portrait-outline" size={16} color={theme.fg} />
              <Text style={styles.ghostText}>{fa ? 'ورود با کد پیامکی' : 'Sign in with SMS code'}</Text>
            </Pressable>
          ) : null}

          {!needsTotp ? (
            <View style={styles.divider}>
              <View style={styles.dividerLine} />
              <Text style={styles.dividerText}>{fa ? 'یا' : 'or'}</Text>
              <View style={styles.dividerLine} />
            </View>
          ) : null}

          {/* Google & Telegram Quick Auth */}
          <View style={styles.oauthRow}>
            <PressableScale
              onPress={() => {
                if (!providers.google) {
                  setProviderHint(fa ? 'کلید Google OAuth در پنل ادمین (بخش تنظیمات) وارد نشده است.' : 'Configure Google OAuth in Admin Settings.');
                  return;
                }
                void (async () => {
                  try {
                    const challenge = await createOAuthPkce();
                    const qs = new URLSearchParams({ redirect: 'kanzhe://auth', code_challenge: challenge });
                    await Linking.openURL(apiUrl(`/api/v1/auth/oauth/google?${qs.toString()}`));
                  } catch {
                    setProviderHint(fa ? 'شروع ورود با گوگل ممکن نشد.' : 'Could not start Google sign-in.');
                  }
                })();
              }}
              style={styles.oauthBtn}
            >
              <View style={styles.gmark}><Text style={styles.gmarkText}>G</Text></View>
              <Text style={styles.oauthText}>{fa ? 'ورود با گوگل' : 'Google'}</Text>
            </PressableScale>

            <PressableScale
              onPress={() => {
                if (!providers.telegram || !providers.telegramBotUsername) {
                  setProviderHint(fa ? 'ربات تلگرام در پنل ادمین (بخش تنظیمات) پیکربندی نشده است.' : 'Configure Telegram Bot in Admin Settings.');
                  return;
                }
                void (async () => {
                  try {
                    const challenge = await createOAuthPkce();
                    const qs = new URLSearchParams({ redirect: 'mobile', code_challenge: challenge });
                    await Linking.openURL(apiUrl(`/api/v1/auth/telegram/widget?${qs.toString()}`));
                  } catch {
                    setProviderHint(fa ? 'شروع ورود با تلگرام ممکن نشد.' : 'Could not start Telegram sign-in.');
                  }
                })();
              }}
              style={styles.oauthBtn}
            >
              <Ionicons name="paper-plane-outline" size={16} color={theme.accentText} />
              <Text style={styles.oauthText}>{fa ? 'ورود با تلگرام' : 'Telegram'}</Text>
            </PressableScale>
          </View>

          {needsTotp && onCancelTotp ? (
            <Pressable onPress={onCancelTotp} style={styles.linkWrap}>
              <Text style={styles.linkText}>{fa ? 'بازگشت به ورود' : 'Back to sign in'}</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </View>
  );

  if (compact) {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 0 }}>
        {form}
      </KeyboardAvoidingView>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { flex: 1, backgroundColor: theme.bg }]}
    >
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      <ScrollView
        contentContainerStyle={styles.screen}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandBlock}>
          <LinearGradient
            colors={[theme.accent, theme.accentSoft]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.orb}
          >
            <Ionicons name="musical-notes" size={27} color={theme.onAccent} />
          </LinearGradient>
          <Text style={styles.wordmark}>{fa ? 'رادیو کانژه' : 'KANZHE RADIO'}</Text>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={styles.title}>{fa ? 'به خانهٔ موسیقی خوش آمدی' : 'Welcome home to music'}</Text>
          <Text style={styles.sub}>
            {fa
              ? 'وارد شو تا پلی‌لیست‌ها، لایک‌ها و پخش‌هایت همه‌جا همراهت باشند.\nحساب نداری؟ همان بالا «ساخت حساب» را بزن.'
              : 'Sign in so your playlists, likes and plays follow you everywhere.\nNo account yet? Pick “Create account” above.'}
          </Text>
        </View>

        {form}

        <Text style={styles.foot}>
          {fa ? 'با ورود، قوانین استفاده و حریم خصوصی کانژه را می‌پذیری.' : 'By signing in you accept Kanzhe’s terms and privacy policy.'}
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const createStyles = (theme: Theme, alignStart: 'left' | 'right', fa: boolean) =>
  StyleSheet.create({
    root: {},
    screen: {
      flexGrow: 1,
      justifyContent: 'center',
      gap: 14,
      paddingHorizontal: 20,
      paddingTop: safeTopInset(24),
      paddingBottom: 26,
    },
    brandBlock: { alignItems: 'center', gap: 8 },
    orb: {
      width: 62,
      height: 62,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
    },
    wordmark: { color: theme.accentText, fontFamily: FONT.bold, fontSize: 11, letterSpacing: 0.5 },
    title: { color: theme.fg, fontFamily: FONT.black, fontSize: 21, lineHeight: 29, textAlign: 'center' },
    sub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11.5, lineHeight: 20, textAlign: 'center' },
    formWrap: { gap: 10 },
    card: {
      backgroundColor: theme.card,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: theme.border,
      padding: 14,
      gap: 10,
    },
    seg: {
      flexDirection: 'row',
      padding: 4,
      gap: 3,
      borderRadius: 999,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
    },
    segBtn: {
      flex: 1,
      minHeight: 38,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
    },
    segBtnOn: { backgroundColor: theme.fg },
    segText: { color: theme.muted, fontFamily: FONT.bold, fontSize: 12 },
    segTextOn: { color: theme.bg },
    panelTitle: { color: theme.fg, fontFamily: FONT.black, fontSize: 16, textAlign: alignStart },
    panelSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, lineHeight: 18, textAlign: alignStart },
    field: { gap: 5 },
    fieldLabel: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, textAlign: alignStart },
    input: {
      minHeight: 44,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: 11,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: theme.fg,
      fontFamily: FONT.regular,
      fontSize: 13,
      ...inputTextStyle(fa),
    },
    inputLtr: {
      minHeight: 44,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: 11,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: theme.fg,
      fontFamily: FONT.regular,
      fontSize: 13,
      textAlign: 'left',
      writingDirection: 'ltr',
    },
    otpInput: {
      minHeight: 50,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: 12,
      paddingHorizontal: 12,
      color: theme.fg,
      fontFamily: FONT.bold,
      fontSize: 19,
      letterSpacing: 6,
      textAlign: 'center',
      fontVariant: ['tabular-nums'],
    },
    passWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: 11,
      paddingHorizontal: 12,
    },
    passInput: {
      flex: 1,
      color: theme.fg,
      fontFamily: FONT.regular,
      fontSize: 13,
      paddingVertical: 10,
      textAlign: 'left',
      writingDirection: 'ltr',
    },
    eyeBtn: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 46,
      borderRadius: 999,
      backgroundColor: theme.fg,
      paddingHorizontal: 16,
    },
    primaryText: { color: theme.bg, fontFamily: FONT.black, fontSize: 13.5 },
    ghostBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      minHeight: 44,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.card,
      paddingHorizontal: 14,
    },
    ghostText: { color: theme.fg, fontFamily: FONT.semi, fontSize: 12 },
    divider: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    dividerLine: { flex: 1, height: 1, backgroundColor: theme.border },
    dividerText: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10 },
    oauthRow: { gap: 8 },
    oauthBtn: {
      width: '100%',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      minHeight: 44,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.card,
      paddingHorizontal: 8,
    },
    gmark: {
      width: 18,
      height: 18,
      borderRadius: 999,
      backgroundColor: theme.fg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    gmarkText: { color: theme.bg, fontFamily: FONT.black, fontSize: 11 },
    oauthText: { color: theme.fg, fontFamily: FONT.semi, fontSize: 11.5 },
    hint: { color: theme.accentText, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 17, textAlign: alignStart },
    err: { color: theme.danger, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 17, textAlign: alignStart },
    linkWrap: { alignItems: 'center', justifyContent: 'center', minHeight: 36 },
    linkText: { color: theme.accentText, fontFamily: FONT.semi, fontSize: 11.5 },
    foot: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10, lineHeight: 18, textAlign: 'center' },
  });
