/**
 * Welcome & onboarding screen.
 *
 * Shown on first launch (and when the user opens "Change Server"). The shipped
 * build already knows its server, so the first screen is a warm greeting with
 * moods and language, not a server form. The server address lives behind the
 * collapsed «پیکربندی پیشرفتهٔ سرور» section and keeps the exact same runtime
 * override behaviour as before (`setRuntimeApiUrl`).
 */
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from './ui/Icon';
import { StatusBar } from 'expo-status-bar';
import { getApiBase, setRuntimeApiUrl } from './config';
import { directionStyle, useAppLang, type AppLang } from './i18n';
import { useAppTheme } from './theme';
import { BrandMark } from './BrandMark';
import { PressableScale } from './ui';
import { FONT, RADIUS, SPACE, TYPE, safeTopInset, typeStyle } from './ui/tokens';

const MOOD_KEYS = ['moodChill', 'moodDrive', 'moodParty', 'moodCafe', 'moodRain', 'moodSleep'] as const;

export function SetupScreen({
  onSaved,
  onCancel,
}: {
  onSaved?: (url: string) => void;
  onCancel?: () => void;
}) {
  const { lang, setLang, isRTL, rowDir, alignStart, m } = useAppLang();
  const { theme, mode } = useAppTheme();
  const [urlInput, setUrlInput] = useState(() => getApiBase() || 'https://kanzhe.ir');
  const [error, setError] = useState('');
  const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [mood, setMood] = useState<string | null>(null);

  const currentBase = getApiBase();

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

  const start = () => {
    if (currentBase) {
      onSaved?.(currentBase);
      return;
    }
    // No build-time server (dev build without EXPO_PUBLIC_API_URL): open the
    // advanced section so the listener can point the app at a server.
    setShowAdvanced(true);
    setError(lang === 'fa' ? 'برای شروع، آدرس سرور را وارد کن' : 'Enter a server address to continue');
  };

  const langOptions: Array<{ id: AppLang; label: string }> = [
    { id: 'fa', label: 'فارسی' },
    { id: 'en', label: 'English' },
  ];

  return (
    <View style={[directionStyle(isRTL), { flex: 1, backgroundColor: theme.bg }]}>
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      {/* Soft crimson bloom behind the mark, matching the splash. */}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: -90,
          alignSelf: 'center',
          width: 340,
          height: 340,
          borderRadius: 170,
          backgroundColor: theme.accent,
          opacity: mode === 'light' ? 0.08 : 0.14,
        }}
      />
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: safeTopInset(28),
          paddingHorizontal: SPACE.xl,
          paddingBottom: SPACE.xl,
          gap: SPACE.xl,
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ alignItems: 'center', gap: SPACE.md, marginTop: SPACE.md }}>
          <View
            style={{
              width: 76,
              height: 76,
              borderRadius: 24,
              backgroundColor: theme.accentSoft,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: theme.border,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <BrandMark size={42} color={theme.accentText} />
          </View>
          <Text style={{ fontSize: 11, fontWeight: '700', color: theme.accentText, letterSpacing: 1.4, fontFamily: FONT.bold }}>
            {lang === 'fa' ? 'کانژه رادیو · هم‌نشین وب' : 'KANZHE RADIO'}
          </Text>
          <Text style={[typeStyle(TYPE.display), { color: theme.fg, textAlign: 'center', fontFamily: FONT.black }]}>
            {lang === 'fa' ? 'شب‌هایت را هم‌نشین شو' : 'A companion for every night'}
          </Text>
          <Text style={[typeStyle(TYPE.body), { color: theme.muted, textAlign: 'center', lineHeight: 24 }]}>
            {lang === 'fa'
              ? 'ترانه، رادیو زنده و آلبوم‌های محبوبت؛ همین‌جا، کنار هم.'
              : 'Songs, live radio and the albums you love, all in one calm place.'}
          </Text>
        </View>

        {/* Mood chips: purely a warm first tap, nothing is stored or sent. */}
        <View style={{ gap: SPACE.sm }}>
          <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
            {lang === 'fa' ? 'الان چه حالی داری؟' : 'How are you feeling right now?'}
          </Text>
          <View style={[stylesWrap.moodRow, { flexDirection: rowDir }]}>
            {MOOD_KEYS.map((key) => {
              const label = m[key];
              const on = mood === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => setMood((cur) => (cur === key ? null : key))}
                  style={{
                    minHeight: 40,
                    paddingHorizontal: 14,
                    borderRadius: RADIUS.pill,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: on ? theme.accentSoft : theme.card,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: on ? theme.accent : theme.border,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '600', color: on ? theme.accentText : theme.fg, fontFamily: FONT.semi }}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Language segmented control */}
        <View style={{ gap: SPACE.sm }}>
          <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>{m.languageTitle}</Text>
          <View
            style={{
              flexDirection: 'row',
              padding: 4,
              borderRadius: RADIUS.pill,
              backgroundColor: theme.card,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: theme.border,
            }}
            accessibilityRole="radiogroup"
          >
            {langOptions.map((opt) => {
              const on = lang === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  onPress={() => setLang(opt.id)}
                  style={{
                    flex: 1,
                    minHeight: 42,
                    borderRadius: RADIUS.pill,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: on ? theme.fg : 'transparent',
                    flexDirection: 'row',
                    gap: 6,
                  }}
                >
                  <Ionicons name={on ? 'checkmark-circle' : 'ellipse-outline'} size={15} color={on ? theme.bg : theme.muted} />
                  <Text style={{ fontSize: 13, fontWeight: '700', color: on ? theme.bg : theme.muted, fontFamily: FONT.bold }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={{ flex: 1 }} />

        <View style={{ gap: SPACE.md }}>
          <PressableScale
            onPress={start}
            accessibilityRole="button"
            style={{
              minHeight: 54,
              borderRadius: 18,
              backgroundColor: theme.accent,
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: rowDir,
              gap: 8,
            }}
          >
            <Ionicons name="play" size={18} color={theme.onAccent} />
            <Text style={{ color: theme.onAccent, fontFamily: FONT.bold, fontSize: 15 }}>
              {lang === 'fa' ? 'شروع شنیدن' : 'Start listening'}
            </Text>
          </PressableScale>

          <Pressable
            onPress={() => setShowAdvanced((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showAdvanced }}
            style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', flexDirection: rowDir, gap: 6 }}
          >
            <Ionicons name="server-outline" size={15} color={theme.muted} />
            <Text style={{ color: theme.muted, fontFamily: FONT.medium, fontSize: 12.5 }}>
              {lang === 'fa' ? 'پیکربندی پیشرفتهٔ سرور' : 'Advanced server settings'}
            </Text>
            <Ionicons name={showAdvanced ? 'chevron-up' : 'chevron-down'} size={14} color={theme.muted} />
          </Pressable>

          {currentBase && !showAdvanced ? (
            <Text style={{ color: theme.muted, fontSize: 10.5, textAlign: 'center', fontFamily: FONT.regular }}>
              {lang === 'fa' ? `سرور فعال: ${currentBase}` : `Active server: ${currentBase}`}
            </Text>
          ) : null}

          {showAdvanced && (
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
              <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
                {lang === 'fa'
                  ? 'آدرس API سرور خود را وارد کنید (مثلاً https://kanzhe.ir)'
                  : 'Enter your Kanzhe API server address (e.g. https://kanzhe.ir)'}
              </Text>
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
                  minHeight: 46,
                  textAlign: 'left',
                }}
                placeholder="https://kanzhe.ir"
                placeholderTextColor={theme.placeholder}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                value={urlInput}
                onChangeText={(v) => { setUrlInput(v); setTestNote(null); }}
                accessibilityLabel={lang === 'fa' ? 'آدرس سرور' : 'Server address'}
              />

              {error ? <Text style={[typeStyle(TYPE.caption), { color: theme.danger, textAlign: alignStart }]}>{error}</Text> : null}
              {testNote ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name={testNote.ok ? 'checkmark-circle' : 'alert-circle'} size={14} color={testNote.ok ? theme.accentText : theme.danger} />
                  <Text style={[typeStyle(TYPE.caption), { color: testNote.ok ? theme.accentText : theme.danger, textAlign: alignStart }]}>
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
                    minHeight: 46,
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
                    minHeight: 46,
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

              <Pressable onPress={() => setShowHelp((v) => !v)} style={{ alignItems: 'center', minHeight: 36, justifyContent: 'center' }}>
                <Text style={{ color: theme.accentText, fontFamily: FONT.medium, fontSize: 12.5 }}>
                  {lang === 'fa' ? 'راهنمای اتصال' : 'Connection help'} {showHelp ? '▴' : '▾'}
                </Text>
              </Pressable>

              {showHelp && (
                <View style={{ gap: 6 }}>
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

              {onCancel ? (
                <Pressable
                  onPress={onCancel}
                  style={{
                    minHeight: 44,
                    borderRadius: RADIUS.sm,
                    borderWidth: 1,
                    borderColor: theme.border,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={{ color: theme.muted, fontFamily: FONT.medium, fontSize: 13 }}>
                    {lang === 'fa' ? 'بازگشت' : 'Cancel'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const stylesWrap = StyleSheet.create({
  moodRow: { flexWrap: 'wrap', gap: SPACE.sm },
});
