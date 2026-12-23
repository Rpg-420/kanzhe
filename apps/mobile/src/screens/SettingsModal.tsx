/**
 * Settings modal — Audio & Quality, Crossfade, Offline-Only, Language,
 * Storage/History, and Account/Server controls.
 *
 * Editorial Utility: every group is a Card, every label/sub pair follows the same
 * value hierarchy, and every toggle sits on a 48px row.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../ui/Icon';
import { apiUrl } from '../config';
import { listDirectDownloads } from '../direct-downloads';
import { EQ_PRESETS, MB_PER_DB, applyPreset, bandLabel, setBandLevel, type EqualizerInfo } from '../equalizer';
import { eqInfo } from '../nativeAudio';
import { directionStyle, useAppLang } from '../i18n';
import { clearRecentHistory } from '../recent-history';
import {
  getAppSettings,
  loadAppSettings,
  subscribeAppSettings,
  updateAppSettings,
  type AppSettings,
  type AudioQuality,
  type CrossfadeSec,
  type ThemeMode,
} from '../settings-store';
import { COLOR_PALETTES, TOUCH_TARGET, useAppTheme, type Theme } from '../theme';
import { Card, SectionHeader, typeStyle } from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE, safeTopInset } from '../ui/tokens';
import { APP_VERSION_CODE, APP_VERSION_NAME } from '../version';

export interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
  me: { id: string; displayName: string; email?: string } | null;
  isAdmin?: boolean;
  onChangeServer: () => void;
  onLogout: () => void;
}

const QUALITIES: AudioQuality[] = ['128', '192', '320'];
const CROSSFADES: CrossfadeSec[] = [0, 2, 4, 6];

const createStyles = (theme: Theme) => StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  header: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(SPACE.sm),
    paddingBottom: SPACE.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  headerTitle: { ...typeStyle(TYPE.title), color: theme.fg, fontFamily: FONT.black },
  closeBtn: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flex: 1 },
  content: { padding: GUTTER, gap: SPACE.md, paddingBottom: SPACE.xxxl },
  notice: {
    ...typeStyle(TYPE.body),
    color: theme.accent,
    backgroundColor: theme.accentSoft,
    padding: SPACE.sm,
    borderRadius: RADIUS.sm,
  },
  group: { gap: SPACE.xs },
  rowCol: { gap: SPACE.sm },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  rowTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  rowSub: { ...typeStyle(TYPE.caption), color: theme.muted },
  chipRow: { gap: SPACE.xs, flexWrap: 'wrap' },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.border },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    minHeight: TOUCH_TARGET,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    minHeight: TOUCH_TARGET,
    paddingVertical: SPACE.xs,
  },
  actionText: { ...typeStyle(TYPE.bodyStrong), flex: 1 },
  field: {
    flex: 1,
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    color: theme.fg,
    ...typeStyle(TYPE.body),
  },
  accentBtn: {
    minHeight: TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: theme.accent,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.sm,
  },
  accentBtnText: { ...typeStyle(TYPE.bodyStrong), color: theme.onAccent },
  dangerBtn: {
    minHeight: TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.danger,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  dangerBtnText: { ...typeStyle(TYPE.bodyStrong), color: theme.danger },
  downloadBtn: {
    minHeight: TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    backgroundColor: theme.accent,
    borderRadius: RADIUS.sm,
    paddingVertical: SPACE.sm,
  },
  downloadText: { ...typeStyle(TYPE.bodyStrong), color: theme.onAccent },
});

export function SettingsModal({
  visible,
  onClose,
  me,
  onChangeServer,
  onLogout,
}: SettingsModalProps) {
  const { lang, isRTL, setLang, rowDir, alignStart, num } = useAppLang();
  const { theme, mode, paletteId, setMode, setPaletteId } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [settings, setSettings] = useState<AppSettings>(() => getAppSettings());
  const [downloadCount, setDownloadCount] = useState(0);
  const [downloadBytes, setDownloadBytes] = useState(0);
  const [eq, setEq] = useState<EqualizerInfo | null>(null);
  const [statusNotice, setStatusNotice] = useState('');
  const [kidPinInput, setKidPinInput] = useState('');
  const [oldKidPinInput, setOldKidPinInput] = useState('');
  const changeKidPin = async (next: string | null) => {
    if (settings.kidPin) {
      const { verifyKidPin } = await import('../kid-lock');
      const result = await verifyKidPin(oldKidPinInput);
      if (!result.ok) { setStatusNotice(fa ? 'پین فعلی نادرست است یا موقتاً قفل شده است.' : 'Current PIN is incorrect or temporarily locked.'); return; }
    }
    try {
      await updateAppSettings({ kidPin: next });
      setKidPinInput(''); setOldKidPinInput('');
      setStatusNotice(fa ? 'تنظیم پین ذخیره شد.' : 'PIN setting saved.');
    } catch { setStatusNotice(fa ? 'ذخیره پین انجام نشد.' : 'PIN update failed.'); }
  };
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateUrl, setUpdateUrl] = useState<string | null>(null);
  const CURRENT_ANDROID_VERSION_CODE = APP_VERSION_CODE;
  const CURRENT_ANDROID_VERSION_NAME = APP_VERSION_NAME;

  const checkForUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateUrl(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(apiUrl('/api/v1/app/version'), { signal: controller.signal });
      if (!res.ok) throw new Error('status');
      const data = await res.json() as { android?: { versionCode?: number; versionName?: string; downloadUrl?: string; releaseNotes?: string } };
      const remote = data?.android;
      if (remote && (remote.versionCode ?? 0) > CURRENT_ANDROID_VERSION_CODE && remote.downloadUrl) {
        setUpdateUrl(remote.downloadUrl);
        setStatusNotice(
          fa
            ? `نسخه جدید ${remote.versionName ?? ''} آماده دانلود است! ${remote.releaseNotes ?? ''}`.trim()
            : `New version ${remote.versionName ?? ''} is available!`,
        );
      } else {
        setStatusNotice(
          fa
            ? `نسخه فعلی (${CURRENT_ANDROID_VERSION_NAME}) کاملاً به‌روز است.`
            : `You are on the latest version (${CURRENT_ANDROID_VERSION_NAME}).`,
        );
      }
    } catch {
      setStatusNotice(fa ? 'بررسی بروزرسانی ناموفق بود.' : 'Could not check for updates.');
    } finally {
      clearTimeout(timer);
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    void loadAppSettings().then(setSettings);
    return subscribeAppSettings(() => setSettings(getAppSettings()));
  }, []);

  useEffect(() => {
    if (!visible) return;
    setStatusNotice('');
    void eqInfo().then(setEq);
    void listDirectDownloads().then((list) => {
      setDownloadCount(list.length);
      setDownloadBytes(list.reduce((sum, f) => sum + f.sizeBytes, 0));
    });
  }, [visible]);

  const fa = lang === 'fa';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, directionStyle(isRTL)]}>
        <View style={[styles.header, { flexDirection: rowDir }]}>
          <Text style={[styles.headerTitle, { textAlign: alignStart }]}>
            {fa ? 'تنظیمات اپلیکیشن' : 'App Settings'}
          </Text>
          <Pressable
            onPress={onClose}
            style={styles.closeBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={fa ? 'بستن' : 'Close'}
          >
            <Ionicons name="close" size={22} color={theme.fg} />
          </Pressable>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {statusNotice ? (
            <Text style={[styles.notice, { textAlign: alignStart }]}>{statusNotice}</Text>
          ) : null}

          {/* Audio & Playback */}
          <SectionHeader title={fa ? 'صدا و کیفیت پخش' : 'Audio & Playback'} icon="musical-notes-outline" />
          <Card style={styles.group}>
            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'کیفیت پخش روی Wi-Fi' : 'Wi-Fi Audio Quality'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {QUALITIES.map((q) => (
                  <Pressable
                    key={q}
                    onPress={() => void updateAppSettings({ wifiQuality: q })}
                    accessibilityRole="radio"
                    accessibilityLabel={`${num(q)} kbps`}
                    accessibilityState={{ selected: settings.wifiQuality === q }}
                    style={{
                      minHeight: TOUCH_TARGET,
                      justifyContent: 'center',
                      paddingHorizontal: SPACE.md,
                      paddingVertical: SPACE.xs,
                      borderRadius: RADIUS.pill,
                      borderWidth: 1,
                      borderColor: settings.wifiQuality === q ? theme.accent : theme.border,
                      backgroundColor: settings.wifiQuality === q ? theme.accentSoft : theme.bg,
                    }}
                  >
                    <Text
                      style={[
                        typeStyle(TYPE.micro),
                        { color: settings.wifiQuality === q ? theme.accent : theme.muted },
                      ]}
                    >
                      {num(q)} kbps
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'کیفیت روی اینترنت سیم‌کارت (ذخیره داده)' : 'Cellular Quality (Data Saver)'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {QUALITIES.map((q) => (
                  <Pressable
                    key={q}
                    onPress={() => void updateAppSettings({ cellularQuality: q })}
                    accessibilityRole="radio"
                    accessibilityLabel={`${num(q)} kbps`}
                    accessibilityState={{ selected: settings.cellularQuality === q }}
                    style={{
                      minHeight: TOUCH_TARGET,
                      justifyContent: 'center',
                      paddingHorizontal: SPACE.md,
                      paddingVertical: SPACE.xs,
                      borderRadius: RADIUS.pill,
                      borderWidth: 1,
                      borderColor: settings.cellularQuality === q ? theme.accent : theme.border,
                      backgroundColor: settings.cellularQuality === q ? theme.accentSoft : theme.bg,
                    }}
                  >
                    <Text
                      style={[
                        typeStyle(TYPE.micro),
                        { color: settings.cellularQuality === q ? theme.accent : theme.muted },
                      ]}
                    >
                      {num(q)} kbps
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'نرمی تغییر آهنگ (Crossfade)' : 'Crossfade / Fade-In'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {CROSSFADES.map((sec) => (
                  <Pressable
                    key={sec}
                    onPress={() => void updateAppSettings({ crossfadeSec: sec })}
                    accessibilityRole="radio"
                    accessibilityLabel={sec === 0 ? (fa ? 'خاموش' : 'Off') : `${sec}s`}
                    accessibilityState={{ selected: settings.crossfadeSec === sec }}
                    style={{
                      minHeight: TOUCH_TARGET,
                      justifyContent: 'center',
                      paddingHorizontal: SPACE.md,
                      paddingVertical: SPACE.xs,
                      borderRadius: RADIUS.pill,
                      borderWidth: 1,
                      borderColor: settings.crossfadeSec === sec ? theme.accent : theme.border,
                      backgroundColor: settings.crossfadeSec === sec ? theme.accentSoft : theme.bg,
                    }}
                  >
                    <Text
                      style={[
                        typeStyle(TYPE.micro),
                        { color: settings.crossfadeSec === sec ? theme.accent : theme.muted },
                      ]}
                    >
                      {sec === 0 ? (fa ? 'خاموش' : 'Off') : `${num(sec)}s`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.rowCol}>
              <View style={[styles.row, { flexDirection: rowDir }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                    {fa ? 'اکولایزر' : 'Equalizer'}
                  </Text>
                  <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                    {eq
                      ? (fa ? `${num(eq.bands.length)} باند روی خروجی صدا` : `${eq.bands.length} bands on the audio output`)
                      : (fa ? 'روی این دستگاه در دسترس نیست' : 'Not available on this device')}
                  </Text>
                </View>
                <Switch
                  value={settings.eqEnabled}
                  disabled={!eq}
                  onValueChange={(v) => void updateAppSettings({ eqEnabled: v })}
                  trackColor={{ false: theme.border, true: theme.accent }}
                  ios_backgroundColor={theme.border}
                />
              </View>
              {eq ? (
                <>
                  <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                    {EQ_PRESETS.map((preset) => (
                      <Pressable
                        key={preset.id}
                        onPress={() => void applyPreset(eq, preset)}
                        accessibilityRole="button"
                        accessibilityLabel={preset.label}
                        style={{
                          minHeight: TOUCH_TARGET,
                          justifyContent: 'center',
                          paddingHorizontal: SPACE.md,
                          paddingVertical: SPACE.xs,
                          borderRadius: RADIUS.pill,
                          borderWidth: 1,
                          borderColor: theme.border,
                          backgroundColor: theme.bg,
                        }}
                      >
                        <Text style={[typeStyle(TYPE.micro), { color: theme.muted }]}>{preset.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {eq.bands.map((band, i) => {
                    const level = settings.eqLevels?.[i] ?? band.levelMb;
                    const db = (level / MB_PER_DB).toFixed(1);
                    const freq = band.freqHz >= 1000
                      ? `${num(Math.round(band.freqHz / 100) / 10)} kHz`
                      : `${num(band.freqHz)} Hz`;
                    return (
                      <View key={`${band.freqHz}-${i}`} style={[styles.row, { flexDirection: rowDir }]}>
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                            {bandLabel(band.freqHz)} · {freq}
                          </Text>
                        </View>
                        <Pressable
                          onPress={() => void setBandLevel(eq, i, level - MB_PER_DB)}
                          accessibilityRole="button"
                          accessibilityLabel={fa ? 'کمتر' : 'Less'}
                          hitSlop={8}
                          style={{ width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' }}
                        >
                          <Ionicons name="remove-circle-outline" size={22} color={theme.muted} />
                        </Pressable>
                        <Text style={[typeStyle(TYPE.micro), { color: theme.fg, minWidth: 52, textAlign: 'center' }]}>
                          {num(db)} dB
                        </Text>
                        <Pressable
                          onPress={() => void setBandLevel(eq, i, level + MB_PER_DB)}
                          accessibilityRole="button"
                          accessibilityLabel={fa ? 'بیشتر' : 'More'}
                          hitSlop={8}
                          style={{ width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' }}
                        >
                          <Ionicons name="add-circle-outline" size={22} color={theme.muted} />
                        </Pressable>
                      </View>
                    );
                  })}
                </>
              ) : null}
            </View>

            <View style={styles.divider} />

            <View style={[styles.row, { flexDirection: rowDir }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                  {fa ? 'پخش خودکار بی‌نهایت' : 'Endless Smart Autoplay'}
                </Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {fa ? 'وقتی صف تمام شد، آهنگ‌های هم‌سبک اضافه شوند' : 'Auto-queue similar tracks when queue ends'}
                </Text>
              </View>
              <Switch
                value={settings.autoPlayEndless}
                onValueChange={(v) => void updateAppSettings({ autoPlayEndless: v })}
                trackColor={{ false: theme.border, true: theme.accent }}
                ios_backgroundColor={theme.border}
              />
            </View>

            <View style={styles.divider} />

            <View style={[styles.row, { flexDirection: rowDir }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                  {fa ? 'حالت فقط آفلاین' : 'Offline-Only Mode'}
                </Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {fa ? 'فقط فایل‌های دانلودشده و پین‌شده پخش شوند' : 'Restrict playback to downloaded/pinned items'}
                </Text>
              </View>
              <Switch
                value={settings.offlineOnly}
                onValueChange={(v) => void updateAppSettings({ offlineOnly: v })}
                trackColor={{ false: theme.border, true: theme.accent }}
                ios_backgroundColor={theme.border}
              />
            </View>

            <View style={styles.divider} />

            <View style={[styles.row, { flexDirection: rowDir }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                  {fa ? 'نمایش متن آهنگ روی کاور' : 'Lyrics on Cover Art'}
                </Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {fa ? 'سطر هم‌زمان جاری روی تصویر آهنگ شناور شود' : 'Float the current synced line over the artwork'}
                </Text>
              </View>
              <Switch
                value={settings.showLyricsOnCover}
                onValueChange={(v) => void updateAppSettings({ showLyricsOnCover: v })}
                trackColor={{ false: theme.border, true: theme.accent }}
                ios_backgroundColor={theme.border}
              />
            </View>

            <View style={styles.divider} />

            <View style={[styles.row, { flexDirection: rowDir }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                  {fa ? 'حالت رانندگی خودکار روی بلوتوث خودرو' : 'Auto Car Mode on Car Bluetooth'}
                </Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {fa ? 'فعال‌سازی خودکار رابط کاربری بزرگ هنگام اتصال به سیستم ماشین' : 'Switch to large controls when car audio connects'}
                </Text>
              </View>
              <Switch
                value={settings.autoCarMode}
                onValueChange={(v) => void updateAppSettings({ autoCarMode: v })}
                trackColor={{ false: theme.border, true: theme.accent }}
                ios_backgroundColor={theme.border}
              />
            </View>
          </Card>

          {/* Appearance */}
          <SectionHeader title={fa ? 'تم، مود و پالت رنگی' : 'Themes & Color Palettes'} icon="color-palette-outline" />
          <Card style={styles.group}>
            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'حالت نمایش' : 'Display Mode'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {(
                  [
                    { key: 'dark', label: fa ? 'تیره (Dark)' : 'Dark' },
                    { key: 'oled', label: fa ? 'مشکی مطلق (OLED)' : 'OLED' },
                    { key: 'light', label: fa ? 'روشن (Light)' : 'Light' },
                  ] as Array<{ key: ThemeMode; label: string }>
                ).map((item) => (
                  <Pressable
                    key={item.key}
                    onPress={() => setMode(item.key)}
                    accessibilityRole="radio"
                    accessibilityLabel={item.label}
                    accessibilityState={{ selected: mode === item.key }}
                    style={{
                      minHeight: TOUCH_TARGET,
                      justifyContent: 'center',
                      paddingHorizontal: SPACE.md,
                      paddingVertical: SPACE.xs,
                      borderRadius: RADIUS.pill,
                      borderWidth: 1,
                      borderColor: mode === item.key ? theme.accent : theme.border,
                      backgroundColor: mode === item.key ? theme.accentSoft : theme.bg,
                    }}
                  >
                    <Text style={[typeStyle(TYPE.micro), { color: mode === item.key ? theme.accent : theme.muted }]}>
                      {item.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'پالت رنگی برنامه' : 'Accent Color Palette'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {COLOR_PALETTES.map((pal) => {
                  const active = paletteId === pal.id;
                  return (
                    <Pressable
                      key={pal.id}
                      onPress={() => setPaletteId(pal.id)}
                      accessibilityRole="radio"
                      accessibilityLabel={fa ? pal.labelFa : pal.labelEn}
                      accessibilityState={{ selected: active }}
                      style={{
                        minHeight: TOUCH_TARGET,
                        flexDirection: rowDir,
                        alignItems: 'center',
                        gap: SPACE.xs,
                        paddingHorizontal: SPACE.md,
                        paddingVertical: SPACE.xs,
                        borderRadius: RADIUS.pill,
                        borderWidth: 1,
                        borderColor: active ? pal.accent : theme.border,
                        backgroundColor: active ? pal.accentSoft : theme.bg,
                      }}
                    >
                      <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: pal.accent }} />
                      <Text style={[typeStyle(TYPE.micro), { color: active ? pal.accent : theme.muted }]}>
                        {fa ? pal.labelFa : pal.labelEn}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={[styles.row, { flexDirection: rowDir }]}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'زبان برنامه' : 'App Language'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {(['fa', 'en'] as const).map((l) => (
                  <Pressable
                    key={l}
                    onPress={() => setLang(l)}
                    accessibilityRole="radio"
                    accessibilityLabel={l === 'fa' ? 'فارسی' : 'English'}
                    accessibilityState={{ selected: lang === l }}
                    style={{
                      minHeight: TOUCH_TARGET,
                      justifyContent: 'center',
                      paddingHorizontal: SPACE.md,
                      paddingVertical: SPACE.xs,
                      borderRadius: RADIUS.pill,
                      borderWidth: 1,
                      borderColor: lang === l ? theme.accent : theme.border,
                      backgroundColor: lang === l ? theme.accentSoft : theme.bg,
                    }}
                  >
                    <Text style={[typeStyle(TYPE.micro), { color: lang === l ? theme.accent : theme.muted }]}>
                      {l === 'fa' ? 'فارسی' : 'English'}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </Card>

          {settings.kidPin && <TextInput secureTextEntry keyboardType="number-pad" maxLength={4} value={oldKidPinInput} onChangeText={setOldKidPinInput} accessibilityLabel={fa ? 'پین فعلی والدین' : 'Current parental PIN'} placeholder={fa ? 'پین فعلی والدین' : 'Current parental PIN'} style={[styles.field, { textAlign: alignStart }]} />}
          {/* Kid Mode PIN */}
          <SectionHeader title={fa ? 'حالت کودک و قفل پین' : 'Kid Mode PIN Lock'} icon="lock-closed-outline" />
          <Card style={styles.group}>
            <Text style={[styles.rowSub, { textAlign: alignStart }]}>
              {settings.kidPin
                ? (fa ? 'پین ۴ رقمی حالت کودک فعال است' : '4-digit Kid Mode PIN is active')
                : (fa ? 'برای محافظت از پروفایل بزرگسال، پین ۴ رقمی بگذارید' : 'Set a 4-digit PIN to lock adult profiles')}
            </Text>
            <View style={{ flexDirection: rowDir, gap: SPACE.sm, alignItems: 'center' }}>
              <TextInput
                style={[styles.field, { textAlign: alignStart }]}
                keyboardType="number-pad"
                maxLength={4}
                secureTextEntry
                placeholder={fa ? 'پین ۴ رقمی (مثلاً 1234)' : '4-digit PIN'}
                placeholderTextColor={theme.placeholder}
                value={kidPinInput}
                onChangeText={setKidPinInput}
                accessibilityLabel={fa ? 'پین حالت کودک' : 'Kid Mode PIN'}
              />
              <Pressable
                onPress={() => {
                  const clean = kidPinInput.trim();
                  if (/^\d{4}$/.test(clean)) {
                    void changeKidPin(clean);
                  } else {
                    setStatusNotice(fa ? 'پین باید دقیقاً ۴ رقم باشد.' : 'PIN must be exactly 4 digits.');
                  }
                }}
                style={styles.accentBtn}
                accessibilityRole="button"
                accessibilityLabel={fa ? 'ثبت پین' : 'Save'}
              >
                <Text style={styles.accentBtnText}>{fa ? 'ثبت پین' : 'Save'}</Text>
              </Pressable>
              {settings.kidPin && (
                <Pressable
                  onPress={() => {
                    void changeKidPin(null);
                  }}
                  style={styles.dangerBtn}
                  accessibilityRole="button"
                  accessibilityLabel={fa ? 'حذف پین' : 'Clear PIN'}
                >
                  <Text style={styles.dangerBtnText}>{fa ? 'حذف' : 'Clear'}</Text>
                </Pressable>
              )}
            </View>
          </Card>

          {/* Storage & History */}
          <SectionHeader title={fa ? 'حافظه و تاریخچه' : 'Storage & History'} icon="folder-open-outline" />
          <Card style={styles.group}>
            <View style={[styles.row, { flexDirection: rowDir }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                  {fa ? 'فضای فایل‌های آفلاین' : 'Offline Downloads Storage'}
                </Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {num(downloadCount)} {fa ? 'فایل' : 'files'} · {num((downloadBytes / (1024 * 1024)).toFixed(1))} MB
                </Text>
              </View>
              <Ionicons name="folder-outline" size={20} color={theme.accent} />
            </View>

            <View style={styles.divider} />

            <Pressable
              onPress={() => {
                void clearRecentHistory().then(() => {
                  setStatusNotice(fa ? 'تاریخچه پخش اخیر پاک شد.' : 'Recent play history cleared.');
                });
              }}
              style={[styles.actionRow, { flexDirection: rowDir }]}
              accessibilityRole="button"
              accessibilityLabel={fa ? 'پاک‌سازی تاریخچه پخش اخیر' : 'Clear Recently Played History'}
            >
              <Ionicons name="trash-outline" size={18} color={theme.warning} />
              <Text style={[styles.actionText, { color: theme.warning, textAlign: alignStart }]}>
                {fa ? 'پاک‌سازی تاریخچه پخش اخیر' : 'Clear Recently Played History'}
              </Text>
            </Pressable>
          </Card>

          {/* Account & Server */}
          <SectionHeader title={fa ? 'حساب و سرور' : 'Account & Server'} icon="person-circle-outline" />
          <Card style={styles.group}>
            {me ? (
              <View style={styles.rowCol}>
                <Text style={[styles.rowTitle, { textAlign: alignStart }]}>{me.displayName}</Text>
                {me.email ? <Text style={[styles.rowSub, { textAlign: alignStart }]}>{me.email}</Text> : null}
              </View>
            ) : (
              <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                {fa ? 'حالت مهمان (وارد نشده)' : 'Guest mode'}
              </Text>
            )}
            <View style={styles.divider} />
            <Pressable
              onPress={() => void checkForUpdate()}
              disabled={checkingUpdate}
              style={[styles.actionRow, { flexDirection: rowDir }]}
              accessibilityRole="button"
              accessibilityLabel={fa ? 'بررسی بروزرسانی' : 'Check for Updates'}
              accessibilityState={{ disabled: checkingUpdate }}
            >
              <Ionicons name="cloud-download-outline" size={18} color={theme.accent} />
              <Text style={[styles.actionText, { color: theme.accent, textAlign: alignStart }]}>
                {checkingUpdate
                  ? (fa ? 'در حال بررسی بروزرسانی…' : 'Checking for updates…')
                  : (fa ? `بررسی بروزرسانی (نسخه ${CURRENT_ANDROID_VERSION_NAME})` : `Check for Updates (v${CURRENT_ANDROID_VERSION_NAME})`)}
              </Text>
            </Pressable>
            {updateUrl ? (
              <Pressable
                onPress={() => void Linking.openURL(updateUrl)}
                style={styles.downloadBtn}
                accessibilityRole="button"
                accessibilityLabel={fa ? 'دانلود نسخه جدید APK' : 'Download Latest APK'}
              >
                <Ionicons name="download-outline" size={18} color={theme.onAccent} />
                <Text style={styles.downloadText}>
                  {fa ? 'دانلود نسخه جدید APK' : 'Download Latest APK'}
                </Text>
              </Pressable>
            ) : null}
            <View style={styles.divider} />
            <Pressable
              onPress={() => { onClose(); onChangeServer(); }}
              style={[styles.actionRow, { flexDirection: rowDir }]}
              accessibilityRole="button"
              accessibilityLabel={fa ? 'تغییر آدرس سرور' : 'Change Server URL'}
            >
              <Ionicons name="server-outline" size={18} color={theme.fg} />
              <Text style={[styles.actionText, { textAlign: alignStart }]}>{fa ? 'تغییر آدرس سرور' : 'Change Server URL'}</Text>
            </Pressable>
            {me && (
              <>
                <View style={styles.divider} />
                <Pressable
                  onPress={() => { onClose(); onLogout(); }}
                  style={[styles.actionRow, { flexDirection: rowDir }]}
                  accessibilityRole="button"
                  accessibilityLabel={fa ? 'خروج از حساب کاربری' : 'Log Out'}
                >
                  <Ionicons name="log-out-outline" size={18} color={theme.danger} />
                  <Text style={[styles.actionText, { color: theme.danger, textAlign: alignStart }]}>
                    {fa ? 'خروج از حساب کاربری' : 'Log Out'}
                  </Text>
                </Pressable>
              </>
            )}
          </Card>
        </ScrollView>
      </View>
    </Modal>
  );
}
