/**
 * Server address configuration screen.
 * Shown when no server URL is configured or when the user chooses "Change Server".
 */
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from './ui/Icon';
import { StatusBar } from 'expo-status-bar';
import { getApiBase, setRuntimeApiUrl } from './config';
import { directionStyle, useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { PressableScale } from './ui';
import { FONT, RADIUS, SPACE, TYPE, safeTopInset, typeStyle } from './ui/tokens';

export function SetupScreen({
  onSaved,
  onCancel,
}: {
  onSaved?: (url: string) => void;
  onCancel?: () => void;
}) {
  const { lang, isRTL, rowDir, alignStart } = useAppLang();
  const { theme, mode } = useAppTheme();
  const [urlInput, setUrlInput] = useState(() => getApiBase() || 'https://kanzhe.ir');
  const [error, setError] = useState('');
  const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  async function testConnection() {
    setError('');
    setTestNote(null);
    const clean = urlInput.trim().replace(/\/+$/, '');
    if (!clean) {
      setError(lang === 'fa' ? 'آدرس سرور را وارد کنید' : 'Enter a server URL');
      return;
    }
    setTesting(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(`${clean}/api/v1/health`, { signal: ctrl.signal });
      if (res.ok) {
        setTestNote({ ok: true, text: lang === 'fa' ? 'اتصال به سرور برقرار شد' : 'Server reachable' });
      } else {
        setTestNote({ ok: false, text: `${lang === 'fa' ? 'پاسخ سرور:' : 'Server status:'} ${res.status}` });
      }
    } catch {
      setTestNote({ ok: false, text: lang === 'fa' ? 'سرور در دسترس نیست یا آدرس نادرست است' : 'Could not reach server' });
    } finally {
      clearTimeout(timer);
      setTesting(false);
    }
  }

  async function save() {
    setError('');
    try {
      const saved = await setRuntimeApiUrl(urlInput);
      onSaved?.(saved);
    } catch (err) {
      setError((err as Error)?.message ?? (lang === 'fa' ? 'آدرس نامعتبر است' : 'Invalid URL'));
    }
  }

  return (
    <View
      style={[
        directionStyle(isRTL),
        {
          flex: 1,
          backgroundColor: theme.bg,
          paddingTop: safeTopInset(24),
          paddingHorizontal: SPACE.xl,
          gap: SPACE.lg,
        },
      ]}
    >
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />

      <View style={{ alignItems: 'center', gap: SPACE.sm }}>
        <View
          style={{
            width: 60,
            height: 60,
            borderRadius: RADIUS.lg,
            backgroundColor: theme.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="server-outline" size={28} color={theme.accent} />
        </View>
        <Text style={[typeStyle(TYPE.title), { color: theme.fg, textAlign: 'center' }]}>
          {lang === 'fa' ? 'اتصال به سرور کانژه' : 'Connect to Kanzhe Server'}
        </Text>
        <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: 'center' }]}>
          {lang === 'fa'
            ? 'آدرس API سرور خود را وارد کنید (مثلاً https://kanzhe.ir)'
            : 'Enter your Kanzhe API server address (e.g. https://kanzhe.ir)'}
        </Text>
      </View>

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
        <TextInput
          style={{
            backgroundColor: theme.surfaceElevated,
            borderColor: theme.border,
            borderWidth: 1,
            borderRadius: RADIUS.sm,
            color: theme.fg,
            fontFamily: FONT.regular,
            fontSize: 14,
            paddingHorizontal: 14,
            paddingVertical: 12,
            textAlign: 'left',
          }}
          placeholder="https://kanzhe.ir"
          placeholderTextColor={theme.placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          value={urlInput}
          onChangeText={(v) => { setUrlInput(v); setTestNote(null); }}
        />

        {error ? <Text style={[typeStyle(TYPE.caption), { color: theme.danger, textAlign: alignStart }]}>{error}</Text> : null}
        {testNote ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name={testNote.ok ? 'checkmark-circle' : 'alert-circle'} size={14} color={testNote.ok ? theme.accent : theme.danger} />
            <Text style={[typeStyle(TYPE.caption), { color: testNote.ok ? theme.accent : theme.danger, textAlign: alignStart }]}>
              {testNote.text}
            </Text>
          </View>
        ) : null}

        <View style={{ flexDirection: rowDir, gap: SPACE.sm }}>
          <PressableScale
            disabled={testing}
            onPress={() => { void testConnection(); }}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 12,
              borderRadius: RADIUS.sm,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surfaceElevated,
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: rowDir,
              gap: 6,
            }}
          >
            {testing ? <ActivityIndicator size="small" color={theme.accent} /> : <Ionicons name="pulse-outline" size={16} color={theme.accent} />}
            <Text style={{ color: theme.fg, fontFamily: FONT.semi, fontSize: 13 }}>
              {lang === 'fa' ? 'تست اتصال' : 'Test'}
            </Text>
          </PressableScale>

          <PressableScale
            onPress={() => { void save(); }}
            style={{
              flex: 1,
              paddingVertical: 12,
              borderRadius: RADIUS.sm,
              backgroundColor: theme.accent,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: theme.onAccent, fontFamily: FONT.bold, fontSize: 14 }}>
              {lang === 'fa' ? 'ذخیره و اتصال' : 'Save & Connect'}
            </Text>
          </PressableScale>
        </View>

        {onCancel ? (
          <Pressable
            onPress={onCancel}
            style={{
              paddingVertical: 10,
              borderRadius: RADIUS.sm,
              borderWidth: 1,
              borderColor: theme.border,
              alignItems: 'center',
            }}
          >
            <Text style={{ color: theme.muted, fontFamily: FONT.medium, fontSize: 13 }}>
              {lang === 'fa' ? 'بازگشت' : 'Cancel'}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <Pressable onPress={() => setShowHelp((v) => !v)} style={{ alignItems: 'center' }}>
        <Text style={{ color: theme.accent, fontFamily: FONT.medium, fontSize: 13 }}>
          {lang === 'fa' ? 'راهنمای اتصال' : 'Connection help'} {showHelp ? '▴' : '▾'}
        </Text>
      </Pressable>

      {showHelp && (
        <View
          style={{
            backgroundColor: theme.card,
            borderRadius: RADIUS.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.border,
            padding: SPACE.md,
            gap: 6,
          }}
        >
          <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
            {lang === 'fa' ? '۱. سرور خود را با آدرس کامل (https://...) وارد کنید.' : '1. Enter full URL including https:// or http://.'}
          </Text>
          <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
            {lang === 'fa' ? '۲. برای شبکه محلی می‌توانید IP و پورت (مثلاً 4001) را بنویسید.' : '2. For LAN servers include the port (e.g. :4001).'}
          </Text>
          <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
            {lang === 'fa' ? '۳. با دکمه «تست اتصال» از برقراری ارتباط مطمئن شوید.' : '3. Tap Test to verify reachability before saving.'}
          </Text>
        </View>
      )}
    </View>
  );
}
