/** Login / register form, also used compactly inside the main shell. */
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { apiUrl } from './config';
import { useAppLang } from './i18n';
import { tr } from './strings';
import { s } from './styles';
import { theme } from './theme';

export interface AuthScreenProps {
  busy: boolean;
  msg: string;
  compact?: boolean;
  /** Password already verified; the account has 2FA on and this is step two. */
  needsTotp?: boolean;
  onCancelTotp?: () => void;
  onSubmit: (
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ) => void;
}

export function AuthScreen({ busy, msg, onSubmit, compact = false, needsTotp = false, onCancelTotp }: AuthScreenProps) {
  const { lang, rowDir } = useAppLang();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [providers, setProviders] = useState<{ google: boolean; telegram: boolean; telegramBotUsername: string | null }>({
    google: false,
    telegram: false,
    telegramBotUsername: null,
  });
  const [providerHint, setProviderHint] = useState('');

  useEffect(() => {
    void fetch(apiUrl('/api/v1/auth/providers'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { google?: boolean; telegram?: boolean; telegramBotUsername?: string | null } | null) => {
        if (d) {
          setProviders({
            google: Boolean(d.google),
            telegram: Boolean(d.telegram),
            telegramBotUsername: d.telegramBotUsername ?? null,
          });
        }
      })
      .catch(() => {});
  }, []);

  const submitLabel = needsTotp ? tr('confirmAction') : mode === 'login' ? tr('login') : tr('register');
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={compact ? [s.center, s.compact] : s.center}>
      <StatusBar style="light" />
      <Text style={s.logo}>{tr('appName')}</Text>
      <Text style={s.artist}>
        {needsTotp ? tr('totpLoginTitle') : mode === 'login' ? tr('login') : tr('register')}
      </Text>
      {mode === 'register' && !needsTotp && (
        <>
          <TextInput
            accessibilityLabel={tr('displayName')}
            style={s.input}
            placeholder={tr('displayName')}
            placeholderTextColor={theme.placeholder}
            value={displayName}
            onChangeText={setDisplayName}
          />
          <TextInput
            accessibilityLabel={lang === 'fa' ? 'نام کاربری (اختیاری)' : 'Username (optional)'}
            style={s.input}
            placeholder={lang === 'fa' ? 'نام کاربری انگلیسی (اختیاری)' : 'Username (optional)'}
            placeholderTextColor={theme.placeholder}
            autoCapitalize="none"
            value={username}
            onChangeText={setUsername}
          />
        </>
      )}
      {!needsTotp && (
        <>
      <TextInput
        accessibilityLabel={mode === 'login' ? (lang === 'fa' ? 'ایمیل یا نام کاربری' : 'Email or Username') : tr('email')}
        style={s.input}
        placeholder={mode === 'login' ? (lang === 'fa' ? 'ایمیل یا نام کاربری' : 'Email or Username') : tr('email')}
        placeholderTextColor={theme.placeholder}
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        accessibilityLabel={tr('password')}
        style={s.input}
        placeholder={tr('password')}
        placeholderTextColor={theme.placeholder}
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
        </>
      )}
      {needsTotp && (
        <TextInput
          accessibilityLabel={tr('totpLoginCode')}
          style={s.input}
          placeholder={tr('totpLoginCode')}
          placeholderTextColor={theme.placeholder}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          maxLength={8}
          value={totpCode}
          onChangeText={setTotpCode}
        />
      )}
      {msg ? <Text style={s.msg}>{msg}</Text> : null}
      {providerHint ? <Text style={[s.msg, { color: theme.accent }]}>{providerHint}</Text> : null}
      <Pressable
        disabled={busy}
        style={s.btn}
        accessibilityLabel={busy ? tr('loading') : submitLabel}
        accessibilityState={busy ? { busy: true } : undefined}
        onPress={() => onSubmit(needsTotp ? 'login' : mode, email, password, displayName, username, needsTotp ? totpCode : undefined)}
      >
        <Text style={s.btnText}>{busy ? '…' : submitLabel}</Text>
      </Pressable>

      {/* Google & Telegram Quick Auth */}
      <View style={{ flexDirection: rowDir, gap: 8, width: '100%', marginTop: 10 }}>
        <Pressable
          onPress={() => {
            if (!providers.google) {
              setProviderHint(lang === 'fa' ? 'کلید Google OAuth در پنل ادمین (بخش تنظیمات) وارد نشده است.' : 'Configure Google OAuth in Admin Settings.');
              return;
            }
            void Linking.openURL(apiUrl('/api/v1/auth/oauth/google?redirect=jamiomusic://auth'));
          }}
          style={{
            flex: 1,
            flexDirection: rowDir,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            paddingVertical: 10,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.border,
            backgroundColor: theme.surfaceElevated,
          }}
        >
          <Ionicons name="logo-google" size={16} color={theme.fg} />
          <Text style={{ color: theme.fg, fontSize: 12, fontWeight: '700' }}>Google</Text>
        </Pressable>

        <Pressable
          onPress={() => {
            if (!providers.telegram || !providers.telegramBotUsername) {
              setProviderHint(lang === 'fa' ? 'ربات تلگرام در پنل ادمین (بخش تنظیمات) پیکربندی نشده است.' : 'Configure Telegram Bot in Admin Settings.');
              return;
            }
            void Linking.openURL(`https://t.me/${providers.telegramBotUsername}`);
          }}
          style={{
            flex: 1,
            flexDirection: rowDir,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            paddingVertical: 10,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.border,
            backgroundColor: theme.surfaceElevated,
          }}
        >
          <Ionicons name="paper-plane-outline" size={16} color={theme.accent} />
          <Text style={{ color: theme.fg, fontSize: 12, fontWeight: '700' }}>Telegram</Text>
        </Pressable>
      </View>

      {needsTotp ? (
        <Pressable onPress={onCancelTotp}>
          <Text style={s.link}>{tr('totpLoginBack')}</Text>
        </Pressable>
      ) : (
        <Pressable onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); }}>
          <Text style={s.link}>{mode === 'login' ? tr('register') : tr('login')}</Text>
        </Pressable>
      )}
    </KeyboardAvoidingView>
  );
}
