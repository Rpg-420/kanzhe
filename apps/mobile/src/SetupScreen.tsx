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
import {
  ActivityIndicator,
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
import { getApiBase, setRuntimeApiUrl } from './config';
import { directionStyle, useAppLang, type AppLang } from './i18n';
import { useAppTheme } from './theme';
import { BrandMark } from './BrandMark';
import { ActionBtn, CardBox } from './ui/proto';
import { FONT, safeTopInset } from './ui/tokens';

const MOOD_KEYS = ['moodChill', 'moodDrive', 'moodParty', 'moodCafe', 'moodRain', 'moodSleep'] as const;

export function SetupScreen({
  onSaved,
  onCancel,
}: {
  onSaved?: (url: string) => void;
  onCancel?: () => void;
}) {
  const { lang, setLang, isRTL, alignStart, m } = useAppLang();
  const { theme, mode } = useAppTheme();
  const fa = lang === 'fa';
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
      setError(fa ? 'آدرس سرور را وارد کنید' : 'Enter a server URL');
      return;
    }
    setTesting(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(`${clean}/api/v1/health`, { signal: ctrl.signal });
      if (res.ok) {
        setTestNote({ ok: true, text: fa ? 'اتصال به سرور برقرار شد' : 'Server reachable' });
      } else {
        setTestNote({ ok: false, text: `${fa ? 'پاسخ سرور:' : 'Server status:'} ${res.status}` });
      }
    } catch {
      setTestNote({ ok: false, text: fa ? 'سرور در دسترس نیست یا آدرس نادرست است' : 'Could not reach server' });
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
      setError((err as Error)?.message ?? (fa ? 'آدرس نامعتبر است' : 'Invalid URL'));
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
    setError(fa ? 'برای شروع، آدرس سرور را وارد کن' : 'Enter a server address to continue');
  };

  const langOptions: Array<{ id: AppLang; label: string }> = [
    { id: 'fa', label: 'فارسی' },
    { id: 'en', label: 'English' },
  ];

  return (
    <View style={[directionStyle(isRTL), { flex: 1, backgroundColor: theme.bg }]}>
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      <ScrollView
        contentContainerStyle={styles.screen}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.mark}>
          <LinearGradient
            colors={[theme.accent, theme.accentSoft]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[styles.orb, { shadowColor: theme.accent }]}
          >
            <BrandMark size={34} color={theme.onAccent} />
          </LinearGradient>
          <Text style={[styles.wordmark, { color: theme.accentText }]}>
            {fa ? 'رادیو کانژه' : 'KANZHE RADIO'}
          </Text>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={[styles.title, { color: theme.fg }]}>
            {fa ? 'شب‌هایت را هم‌نشین شو' : 'A companion for every night'}
          </Text>
          <Text style={[styles.sub, { color: theme.muted }]}>
            {fa
              ? 'ترانه، رادیو زنده و آلبوم‌های محبوبت؛ همین‌جا، کنار هم.\nحساب نداری؟ بعداً هم می‌توانی مهمان بمانی.'
              : 'Songs, live radio and the albums you love, all in one calm place.\nNo account? You can keep listening as a guest.'}
          </Text>
        </View>

        <View style={{ gap: 10 }}>
          {/* Mood chips: purely a warm first tap, nothing is stored or sent. */}
          <View style={styles.field}>
            <Text style={[styles.fieldLabel, { color: theme.muted, textAlign: alignStart }]}>
              {fa ? 'الان چه حالی داری؟ (اختیاری)' : 'How are you feeling right now? (optional)'}
            </Text>
            <View style={styles.moodRow}>
              {MOOD_KEYS.map((key) => {
                const label = m[key];
                const on = mood === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={label}
                    hitSlop={6}
                    onPress={() => setMood((cur) => (cur === key ? null : key))}
                    style={({ pressed }) => ({
                      minHeight: 36,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 999,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: on ? theme.accentSoft : theme.card,
                      borderWidth: 1,
                      borderColor: on ? theme.accent : theme.border,
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontFamily: FONT.bold,
                        color: on ? theme.accentText : theme.muted,
                      }}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Language segmented control */}
          <View style={styles.field}>
            <Text style={[styles.fieldLabel, { color: theme.muted, textAlign: alignStart }]}>{m.languageTitle}</Text>
            <View
              style={[styles.seg, { backgroundColor: theme.card, borderColor: theme.border }]}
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
                    style={[styles.segBtn, on && { backgroundColor: theme.fg }]}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontFamily: FONT.bold,
                        color: on ? theme.bg : theme.muted,
                      }}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <ActionBtn
            variant="primary"
            block
            icon={isRTL ? 'arrow-back' : 'arrow-forward'}
            label={fa ? 'شروع شنیدن' : 'Start listening'}
            onPress={start}
            style={{ marginTop: 2 }}
          />

          <Pressable
            onPress={() => setShowAdvanced((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showAdvanced }}
            accessibilityLabel={fa ? 'پیکربندی پیشرفتهٔ سرور' : 'Advanced server settings'}
            style={({ pressed }) => [styles.textToggle, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Ionicons name="server-outline" size={15} color={theme.muted} />
            <Text style={[styles.textToggleLabel, { color: theme.muted }]}>
              {fa ? 'پیکربندی پیشرفتهٔ سرور' : 'Advanced server settings'}
            </Text>
            <Ionicons name={showAdvanced ? 'chevron-up' : 'chevron-down'} size={14} color={theme.muted} />
          </Pressable>

          {currentBase && !showAdvanced ? (
            <Text style={[styles.activeServer, { color: theme.muted }]}>
              {fa ? `سرور فعال: ${currentBase}` : `Active server: ${currentBase}`}
            </Text>
          ) : null}

          {showAdvanced && (
            <CardBox style={{ gap: 10 }}>
              <View style={styles.field}>
                <Text style={[styles.fieldLabel, { color: theme.muted, textAlign: alignStart }]}>
                  {fa ? 'آدرس سرور' : 'Server address'}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    { backgroundColor: theme.bg, borderColor: theme.border, color: theme.fg },
                  ]}
                  placeholder="https://kanzhe.ir"
                  placeholderTextColor={theme.placeholder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  value={urlInput}
                  onChangeText={(v) => {
                    setUrlInput(v);
                    setTestNote(null);
                  }}
                  accessibilityLabel={fa ? 'آدرس سرور' : 'Server address'}
                />
                <Text style={[styles.helper, { color: theme.muted, textAlign: alignStart }]}>
                  {fa
                    ? 'آدرس API سرور خود را وارد کنید (مثلاً https://kanzhe.ir)'
                    : 'Enter your Kanzhe API server address (e.g. https://kanzhe.ir)'}
                </Text>
              </View>

              {error ? (
                <Text style={[styles.helper, { color: theme.danger, textAlign: alignStart }]}>{error}</Text>
              ) : null}
              {testNote ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons
                    name={testNote.ok ? 'checkmark-circle' : 'alert-circle'}
                    size={14}
                    color={testNote.ok ? theme.accentText : theme.danger}
                  />
                  <Text
                    style={[
                      styles.helper,
                      { flex: 1, color: testNote.ok ? theme.accentText : theme.danger, textAlign: alignStart },
                    ]}
                  >
                    {testNote.text}
                  </Text>
                </View>
              ) : null}

              <View style={{ flexDirection: 'row', gap: 8 }}>
                <ActionBtn
                  variant="ghost"
                  icon={testing ? undefined : 'pulse-outline'}
                  label={testing ? (fa ? 'در حال تست…' : 'Testing…') : (fa ? 'تست اتصال' : 'Test')}
                  disabled={testing}
                  onPress={() => {
                    void testConnection();
                  }}
                  style={{ flex: 1 }}
                />
                <ActionBtn
                  variant="primary"
                  icon="checkmark-circle-outline"
                  label={fa ? 'ذخیره و اتصال' : 'Save & Connect'}
                  onPress={() => {
                    void save();
                  }}
                  style={{ flex: 1 }}
                />
              </View>
              {testing ? (
                <View style={{ flexDirection: 'row', justifyContent: 'center' }}>
                  <ActivityIndicator size="small" color={theme.accent} />
                </View>
              ) : null}

              <Pressable
                onPress={() => setShowHelp((v) => !v)}
                accessibilityRole="button"
                accessibilityState={{ expanded: showHelp }}
                accessibilityLabel={fa ? 'راهنمای اتصال' : 'Connection help'}
                style={({ pressed }) => [styles.helpToggle, { opacity: pressed ? 0.6 : 1 }]}
              >
                <Text style={[styles.textToggleLabel, { color: theme.accentText }]}>
                  {fa ? 'راهنمای اتصال' : 'Connection help'}
                </Text>
                <Ionicons name={showHelp ? 'chevron-up' : 'chevron-down'} size={14} color={theme.accentText} />
              </Pressable>

              {showHelp && (
                <View style={{ gap: 5 }}>
                  <Text style={[styles.helper, { color: theme.muted, textAlign: alignStart }]}>
                    {fa
                      ? '۱. سرور خود را با آدرس کامل (https://...) وارد کنید.'
                      : '1. Enter full URL including https:// or http://.'}
                  </Text>
                  <Text style={[styles.helper, { color: theme.muted, textAlign: alignStart }]}>
                    {fa
                      ? '۲. برای شبکهٔ محلی می‌توانید IP و پورت (مثلاً 4001) را بنویسید.'
                      : '2. For LAN servers include the port (e.g. :4001).'}
                  </Text>
                  <Text style={[styles.helper, { color: theme.muted, textAlign: alignStart }]}>
                    {fa
                      ? '۳. با دکمهٔ «تست اتصال» از برقراری ارتباط مطمئن شوید.'
                      : '3. Tap Test to verify reachability before saving.'}
                  </Text>
                </View>
              )}

              {onCancel ? (
                <ActionBtn
                  variant="text"
                  small
                  block
                  label={fa ? 'بازگشت' : 'Cancel'}
                  onPress={onCancel}
                />
              ) : null}
            </CardBox>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 20,
    paddingTop: safeTopInset(20),
    paddingBottom: 24,
  },
  mark: { alignItems: 'center', gap: 8 },
  orb: {
    width: 68,
    height: 68,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.32,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 12 },
    elevation: 10,
  },
  wordmark: { fontFamily: FONT.bold, fontSize: 11, letterSpacing: 0.5 },
  title: { fontFamily: FONT.black, fontSize: 22, lineHeight: 30, textAlign: 'center' },
  sub: { fontFamily: FONT.regular, fontSize: 11.5, lineHeight: 20, textAlign: 'center' },
  field: { gap: 5 },
  fieldLabel: { fontFamily: FONT.regular, fontSize: 11 },
  moodRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  seg: {
    flexDirection: 'row',
    padding: 4,
    gap: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  segBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: FONT.regular,
    fontSize: 12.5,
    textAlign: 'left',
    writingDirection: 'ltr',
  },
  helper: { fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 17 },
  textToggle: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  textToggleLabel: { fontFamily: FONT.semi, fontSize: 11.5 },
  activeServer: { fontFamily: FONT.regular, fontSize: 10, textAlign: 'center' },
  helpToggle: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
});
