/**
 * Settings modal — grouped prototype cards: «پخش»، «ظاهر»، «حساب و اعلان‌ها»،
 * «حالت کودک»، «حافظه و تاریخچه» و «درباره».
 *
 * Every row maps to a real setting key in settings-store, a real native EQ call,
 * the server version endpoint, or the download list — nothing is decorative.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { BackHandler, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../ui/Icon';
import { apiUrl } from '../config';
import { listDirectDownloads } from '../direct-downloads';
import { EQ_PRESETS, MB_PER_DB, applyPreset, bandLabel, setBandLevel, type EqualizerInfo } from '../equalizer';
import { eqInfo } from '../nativeAudio';
import { directionStyle, inputTextStyle, useAppLang } from '../i18n';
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
import { COLOR_PALETTES, useAppTheme } from '../theme';
import {
  ActionBtn,
  CardBox,
  FilterChip,
  ScreenHead,
  SetList,
  SetRow,
  Toggle,
} from '../ui/proto';
import { FONT, GUTTER, safeBottomInset, safeTopInset } from '../ui/tokens';
import { DEFAULT_FONT_ID, FONT_FAMILIES, FONT_IDS, isFontId, type FontId } from '../ui/fonts';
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

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: FONT.bold, fontSize: 11, color: theme.muted, marginHorizontal: 2, textAlign: alignStart }}>
        {title}
      </Text>
      {children}
    </View>
  );
}

export function SettingsModal({
  visible,
  onClose,
  me,
  onChangeServer,
  onLogout,
}: SettingsModalProps) {
  const { lang, isRTL, setLang, rowDir, alignStart, num } = useAppLang();
  const { theme, mode, paletteId, setMode, setPaletteId } = useAppTheme();
  const fa = lang === 'fa';
  const t = (a: string, b: string) => (fa ? a : b);
  const [settings, setSettings] = useState<AppSettings>(() => getAppSettings());
  const [downloadCount, setDownloadCount] = useState(0);
  const [downloadBytes, setDownloadBytes] = useState(0);
  const [eq, setEq] = useState<EqualizerInfo | null>(null);
  const [eqOpen, setEqOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState('');
  const [kidPinInput, setKidPinInput] = useState('');
  const [oldKidPinInput, setOldKidPinInput] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateUrl, setUpdateUrl] = useState<string | null>(null);
  const [fontNotice, setFontNotice] = useState(false);
  const CURRENT_ANDROID_VERSION_CODE = APP_VERSION_CODE;
  const CURRENT_ANDROID_VERSION_NAME = APP_VERSION_NAME;

  const selectedFont: FontId = isFontId(settings.fontFamily) ? settings.fontFamily : DEFAULT_FONT_ID;
  // The sheet never loads extra faces: doing that crashed Android 11 inside
  // HarfBuzz (SIGBUS) while laying out the chip row. Names render in the face
  // that is actually loaded, and the sample below shows the live face too.

  const changeKidPin = async (next: string | null) => {
    if (settings.kidPin) {
      const { verifyKidPin } = await import('../kid-lock');
      const result = await verifyKidPin(oldKidPinInput);
      if (!result.ok) { setStatusNotice(t('پین فعلی نادرست است یا موقتاً قفل شده است.', 'Current PIN is incorrect or temporarily locked.')); return; }
    }
    try {
      await updateAppSettings({ kidPin: next });
      setKidPinInput(''); setOldKidPinInput('');
      setStatusNotice(t('تنظیم پین ذخیره شد.', 'PIN setting saved.'));
    } catch { setStatusNotice(t('ذخیره پین انجام نشد.', 'PIN update failed.')); }
  };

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
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  useEffect(() => {
    if (!visible) return;
    setStatusNotice('');
    void eqInfo().then(setEq);
    void listDirectDownloads().then((list) => {
      setDownloadCount(list.length);
      setDownloadBytes(list.reduce((sum, f) => sum + f.sizeBytes, 0));
    });
  }, [visible]);

  const qualityLabel = (q: AudioQuality) => `${q === '320' ? t('بالا', 'High') : q === '192' ? t('متوسط', 'Medium') : t('سبک', 'Low')} (${num(q)})`;
  const nextQuality = (q: AudioQuality): AudioQuality => QUALITIES[(QUALITIES.indexOf(q) + 1) % QUALITIES.length]!;
  const crossfadeLabel = (sec: CrossfadeSec) => (sec === 0 ? t('خاموش', 'Off') : `${num(sec)} ${t('ثانیه', 's')}`);
  const nextCrossfade = (sec: CrossfadeSec): CrossfadeSec => CROSSFADES[(CROSSFADES.indexOf(sec) + 1) % CROSSFADES.length]!;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        root: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.bg, zIndex: 60 },
        content: {
          paddingHorizontal: GUTTER,
          paddingTop: safeTopInset(8),
          paddingBottom: safeBottomInset(40),
          gap: 12,
        },
        field: {
          flex: 1,
          minHeight: 44,
          backgroundColor: theme.bg,
          borderWidth: 1,
          borderColor: theme.border,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 9,
          color: theme.fg,
          fontSize: 12.5,
          fontFamily: FONT.regular,
          ...inputTextStyle(isRTL),
        },
        notice: {
          fontFamily: FONT.semi,
          fontSize: 11.5,
          lineHeight: 18,
          color: theme.accentText,
          backgroundColor: theme.accentSoft,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: 11,
          textAlign: alignStart,
        },
      }),
    [theme, alignStart, isRTL],
  );

  if (!visible) return null;

  return (
    <View style={[styles.root, directionStyle(isRTL)]}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
          <ScreenHead title={t('تنظیمات', 'Settings')} sub={t('برنامه را مثل خودت تنظیم کن', 'Tune the app to your taste')} onBack={onClose} />

          {statusNotice ? <Text style={styles.notice}>{statusNotice}</Text> : null}

          {/* پخش */}
          <Group title={t('پخش', 'Playback')}>
            <SetList>
              <SetRow
                icon="cloud-offline-outline"
                title={t('پخش فقط آفلاین', 'Offline-only playback')}
                sub={t('فقط فایل‌های دانلودشده و پین‌شده پخش شوند', 'Play downloaded and pinned items only')}
                right={
                  <Toggle
                    on={settings.offlineOnly}
                    onChange={(v) => void updateAppSettings({ offlineOnly: v })}
                    accessibilityLabel={t('پخش فقط آفلاین', 'Offline-only playback')}
                  />
                }
              />
              <SetRow
                icon="headset-outline"
                title={t('کیفیت پخش', 'Audio quality')}
                sub={t('در شبکهٔ وای‌فای', 'On Wi-Fi')}
                value={qualityLabel(settings.wifiQuality)}
                onPress={() => void updateAppSettings({ wifiQuality: nextQuality(settings.wifiQuality) })}
              />
              <SetRow
                icon="cellular-outline"
                title={t('کیفیت شبکهٔ همراه', 'Cellular quality')}
                sub={t('برای ذخیرهٔ داده', 'To save data')}
                value={qualityLabel(settings.cellularQuality)}
                onPress={() => void updateAppSettings({ cellularQuality: nextQuality(settings.cellularQuality) })}
              />
              <SetRow
                icon="swap-horizontal-outline"
                title={t('نرمی تغییر آهنگ', 'Crossfade')}
                sub={t('محو تدریجی بین دو قطعه', 'Gentle fade between tracks')}
                value={crossfadeLabel(settings.crossfadeSec)}
                onPress={() => void updateAppSettings({ crossfadeSec: nextCrossfade(settings.crossfadeSec) })}
              />
              <SetRow
                icon="options-outline"
                title={t('اکولایزر', 'Equalizer')}
                sub={
                  eq
                    ? t(`${num(eq.bands.length)} باند روی خروجی صدا`, `${eq.bands.length} bands on the audio output`)
                    : t('روی این دستگاه در دسترس نیست', 'Not available on this device')
                }
                right={
                  <Toggle
                    on={settings.eqEnabled}
                    disabled={!eq}
                    onChange={(v) => void updateAppSettings({ eqEnabled: v })}
                    accessibilityLabel={t('اکولایزر', 'Equalizer')}
                  />
                }
              />
              <SetRow
                icon="infinite-outline"
                title={t('پخش خودکار بی‌نهایت', 'Endless autoplay')}
                sub={t('وقتی صف تمام شد، آهنگ‌های هم‌سبک اضافه شوند', 'Queue similar tracks when the queue ends')}
                right={
                  <Toggle
                    on={settings.autoPlayEndless}
                    onChange={(v) => void updateAppSettings({ autoPlayEndless: v })}
                    accessibilityLabel={t('پخش خودکار بی‌نهایت', 'Endless autoplay')}
                  />
                }
              />
              <SetRow
                icon="text-outline"
                title={t('نمایش متن آهنگ روی کاور', 'Lyrics on cover art')}
                sub={t('سطر هم‌زمان جاری روی تصویر آهنگ شناور شود', 'Float the current synced line over the artwork')}
                right={
                  <Toggle
                    on={settings.showLyricsOnCover}
                    onChange={(v) => void updateAppSettings({ showLyricsOnCover: v })}
                    accessibilityLabel={t('نمایش متن آهنگ روی کاور', 'Lyrics on cover art')}
                  />
                }
              />
              <SetRow
                icon="car-outline"
                title={t('حالت رانندگی خودکار روی بلوتوث خودرو', 'Auto car mode on car Bluetooth')}
                sub={t('فعال‌سازی خودکار رابط کاربری بزرگ هنگام اتصال به سیستم ماشین', 'Switch to large controls when car audio connects')}
                right={
                  <Toggle
                    on={settings.autoCarMode}
                    onChange={(v) => void updateAppSettings({ autoCarMode: v })}
                    accessibilityLabel={t('حالت رانندگی خودکار', 'Auto car mode')}
                  />
                }
                last
              />
            </SetList>

            {eq && settings.eqEnabled ? (
              <CardBox style={{ gap: 10 }}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart }}>
                    {t('تنظیم اکولایزر', 'Equalizer tuning')}
                  </Text>
                  <ActionBtn
                    variant="text"
                    small
                    label={eqOpen ? t('بستن', 'Close') : t('باز کردن', 'Open')}
                    onPress={() => setEqOpen((v) => !v)}
                  />
                </View>
                {eqOpen ? (
                  <>
                    <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                      {EQ_PRESETS.map((preset) => (
                        <FilterChip
                          key={preset.id}
                          label={preset.label}
                          onPress={() => void applyPreset(eq, preset)}
                        />
                      ))}
                    </View>
                    {eq.bands.map((band, i) => {
                      const level = settings.eqLevels?.[i] ?? band.levelMb;
                      const db = (level / MB_PER_DB).toFixed(1);
                      const freq = band.freqHz >= 1000
                        ? `${num(Math.round(band.freqHz / 100) / 10)} kHz`
                        : `${num(band.freqHz)} Hz`;
                      return (
                        <View key={`${band.freqHz}-${i}`} style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <Text style={{ flex: 1, color: theme.fg, fontFamily: FONT.semi, fontSize: 12, textAlign: alignStart }}>
                            {bandLabel(band.freqHz)} · {freq}
                          </Text>
                          <Pressable
                            onPress={() => void setBandLevel(eq, i, level - MB_PER_DB)}
                            accessibilityRole="button"
                            accessibilityLabel={t('کمتر', 'Less')}
                            hitSlop={8}
                            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
                          >
                            <Ionicons name="remove-circle-outline" size={22} color={theme.muted} />
                          </Pressable>
                          <Text style={{ color: theme.fg, fontFamily: FONT.semi, fontSize: 11, minWidth: 52, textAlign: 'center' }}>
                            {num(db)} dB
                          </Text>
                          <Pressable
                            onPress={() => void setBandLevel(eq, i, level + MB_PER_DB)}
                            accessibilityRole="button"
                            accessibilityLabel={t('بیشتر', 'More')}
                            hitSlop={8}
                            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
                          >
                            <Ionicons name="add-circle-outline" size={22} color={theme.muted} />
                          </Pressable>
                        </View>
                      );
                    })}
                  </>
                ) : null}
              </CardBox>
            ) : null}
          </Group>

          {/* ظاهر */}
          <Group title={t('ظاهر', 'Appearance')}>
            <SetList>
              <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border }}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 10 }}>
                  <Ionicons name="moon-outline" size={17} color={theme.muted} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: theme.fg, fontFamily: FONT.medium, fontSize: 12.5, textAlign: alignStart }}>
                      {t('پوستهٔ برنامه', 'App theme')}
                    </Text>
                    <Text style={{ color: theme.muted, fontFamily: FONT.regular, fontSize: 10, textAlign: alignStart }}>
                      {t('همین حالا امتحان کن', 'Try it right now')}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: rowDir, gap: 6 }}>
                  {(
                    [
                      { key: 'dark', label: t('تیره', 'Dark') },
                      { key: 'oled', label: t('تیرهٔ مطلق', 'Pure black') },
                      { key: 'light', label: t('روشن', 'Light') },
                    ] as Array<{ key: ThemeMode; label: string }>
                  ).map((item) => (
                    <ThemePill
                      key={item.key}
                      label={item.label}
                      active={mode === item.key}
                      onPress={() => setMode(item.key)}
                    />
                  ))}
                </View>
              </View>

              <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border }}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 10 }}>
                  <Ionicons name="color-palette-outline" size={17} color={theme.muted} />
                  <Text style={{ color: theme.fg, fontFamily: FONT.medium, fontSize: 12.5, textAlign: alignStart }}>
                    {t('پالت رنگی', 'Accent palette')}
                  </Text>
                </View>
                <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                  {COLOR_PALETTES.map((pal) => {
                    const active = paletteId === pal.id;
                    return (
                      <Pressable
                        key={pal.id}
                        onPress={() => setPaletteId(pal.id)}
                        accessibilityRole="radio"
                        accessibilityLabel={fa ? pal.labelFa : pal.labelEn}
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => ({
                          minHeight: 38,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          paddingHorizontal: 11,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: active ? pal.accent : theme.border,
                          backgroundColor: active ? pal.accentSoft : theme.card,
                          opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <View style={{ width: 11, height: 11, borderRadius: 999, backgroundColor: pal.accent }} />
                        <Text style={{ fontFamily: FONT.semi, fontSize: 10.5, color: active ? pal.accent : theme.muted }}>
                          {fa ? pal.labelFa : pal.labelEn}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border }}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 10 }}>
                  <Ionicons name="text-outline" size={17} color={theme.muted} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: theme.fg, fontFamily: FONT.medium, fontSize: 12.5, textAlign: alignStart }}>
                      {t('فونت رابط', 'Interface font')}
                    </Text>
                    <Text style={{ color: theme.muted, fontFamily: FONT.regular, fontSize: 10, lineHeight: 16, textAlign: alignStart }}>
                      {t('پس از انتخاب، برای اعمال کامل اپ را یک‌بار ببندید و دوباره باز کنید', 'After choosing, close and reopen the app once to apply it everywhere')}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                  {FONT_IDS.map((id) => {
                    const fam = FONT_FAMILIES[id];
                    const active = selectedFont === id;
                    return (
                      <Pressable
                        key={id}
                        onPress={() => { void updateAppSettings({ fontFamily: id }); setFontNotice(true); }}
                        accessibilityRole="radio"
                        accessibilityLabel={fa ? fam.fa : fam.en}
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => ({
                          minHeight: 40,
                          flexDirection: rowDir,
                          alignItems: 'center',
                          gap: 6,
                          paddingHorizontal: 11,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? theme.accentSoft : theme.card,
                          opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <Text style={{ fontFamily: FONT.regular, fontSize: 11.5, color: active ? theme.accent : theme.fg }}>
                          {fa ? fam.fa : fam.en}
                        </Text>
                        <Text style={{ fontFamily: FONT.regular, fontSize: 9, color: theme.muted }}>
                          {fa ? fam.en : fam.fa}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <View style={{ padding: 10, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.border, backgroundColor: theme.card, gap: 2 }}>
                  <Text style={{ fontFamily: FONT.medium, fontSize: 15, color: theme.fg, textAlign: alignStart }}>
                    {t('کانژه، صدای موسیقی ایران ۱۴۰۵', 'Kanzhe, the sound of Iranian music 1405')}
                  </Text>
                  <Text style={{ fontFamily: FONT.regular, fontSize: 11.5, color: theme.muted, textAlign: alignStart }}>
                    Kanzhe Radio 2026 · 128 kbps
                  </Text>
                </View>
                <View style={{ flexDirection: rowDir, gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <ActionBtn
                    variant="ghost"
                    small
                    label={t('بازگشت به پیش‌فرض (ایران‌سنس)', 'Reset to default (IRANSans)')}
                    onPress={() => { void updateAppSettings({ fontFamily: DEFAULT_FONT_ID }); setFontNotice(true); }}
                  />
                  {fontNotice ? (
                    <>
                      <Text style={{ flex: 1, minWidth: 120, color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 17, textAlign: alignStart }}>
                        {t('انتخاب ذخیره شد. برای اعمال کامل، اپ را ببندید و دوباره باز کنید.', 'Choice saved. Close and reopen the app to apply it fully.')}
                      </Text>
                      {Platform.OS === 'android' ? (
                        <ActionBtn variant="text" small label={t('بستن اپ', 'Close app')} onPress={() => BackHandler.exitApp()} />
                      ) : null}
                    </>
                  ) : null}
                </View>
              </View>
              <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 8 }}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 10 }}>
                  <Ionicons name="language-outline" size={17} color={theme.muted} />
                  <Text style={{ color: theme.fg, fontFamily: FONT.medium, fontSize: 12.5, textAlign: alignStart }}>
                    {t('زبان برنامه', 'App language')}
                  </Text>
                </View>
                <View style={{ flexDirection: rowDir, gap: 6 }}>
                  {(['fa', 'en'] as const).map((l) => (
                    <ThemePill
                      key={l}
                      label={l === 'fa' ? 'فارسی' : 'English'}
                      active={lang === l}
                      onPress={() => setLang(l)}
                    />
                  ))}
                </View>
              </View>
            </SetList>
          </Group>

          {/* حساب و اعلان‌ها */}
          <Group title={t('حساب و اعلان‌ها', 'Account & notifications')}>
            <SetList>
              <SetRow
                icon="person-outline"
                title={me ? me.displayName : t('حالت مهمان', 'Guest mode')}
                sub={me ? (me.email ?? t('بدون ایمیل', 'No email')) : t('وارد حساب نشده‌ای', 'Not signed in')}
              />
              <SetRow
                icon="cloud-download-outline"
                title={t('آفلاین و حافظه', 'Offline & storage')}
                sub={`${num(downloadCount)} ${t('فایل', 'files')} · ${num((downloadBytes / (1024 * 1024)).toFixed(1))} ${t('مگابایت', 'MB')}`}
              />
              <SetRow
                icon="server-outline"
                title={t('تغییر آدرس سرور', 'Change server URL')}
                onPress={() => { onClose(); onChangeServer(); }}
              />
              {me ? (
                <SetRow
                  icon="log-out-outline"
                  title={t('خروج از حساب', 'Sign out')}
                  danger
                  last
                  onPress={() => { onClose(); onLogout(); }}
                />
              ) : null}
            </SetList>
          </Group>

          {/* حالت کودک */}
          <Group title={t('حالت کودک و قفل پین', 'Kid mode PIN lock')}>
            <CardBox style={{ gap: 10 }}>
              <Text style={{ color: theme.muted, fontFamily: FONT.regular, fontSize: 11, lineHeight: 18, textAlign: alignStart }}>
                {settings.kidPin
                  ? t('پین ۴ رقمی حالت کودک فعال است', '4-digit Kid Mode PIN is active')
                  : t('برای محافظت از پروفایل بزرگسال، پین ۴ رقمی بگذارید', 'Set a 4-digit PIN to lock adult profiles')}
              </Text>
              {settings.kidPin ? (
                <TextInput
                  secureTextEntry
                  keyboardType="number-pad"
                  maxLength={4}
                  value={oldKidPinInput}
                  onChangeText={setOldKidPinInput}
                  accessibilityLabel={t('پین فعلی والدین', 'Current parental PIN')}
                  placeholder={t('پین فعلی والدین', 'Current parental PIN')}
                  placeholderTextColor={theme.muted}
                  style={styles.field}
                />
              ) : null}
              <View style={{ flexDirection: rowDir, gap: 8, alignItems: 'center' }}>
                <TextInput
                  style={styles.field}
                  keyboardType="number-pad"
                  maxLength={4}
                  secureTextEntry
                  placeholder={t('پین ۴ رقمی (مثلاً ۱۲۳۴)', '4-digit PIN')}
                  placeholderTextColor={theme.muted}
                  value={kidPinInput}
                  onChangeText={setKidPinInput}
                  accessibilityLabel={t('پین حالت کودک', 'Kid Mode PIN')}
                />
                <ActionBtn
                  variant="primary"
                  small
                  label={t('ثبت پین', 'Save')}
                  onPress={() => {
                    const clean = kidPinInput.trim();
                    if (/^\d{4}$/.test(clean)) {
                      void changeKidPin(clean);
                    } else {
                      setStatusNotice(t('پین باید دقیقاً ۴ رقم باشد.', 'PIN must be exactly 4 digits.'));
                    }
                  }}
                />
                {settings.kidPin ? (
                  <ActionBtn variant="ghost" small label={t('حذف', 'Clear')} onPress={() => { void changeKidPin(null); }} style={{ borderColor: theme.danger }} />
                ) : null}
              </View>
            </CardBox>
          </Group>

          {/* حافظه و تاریخچه */}
          <Group title={t('حافظه و تاریخچه', 'Storage & history')}>
            <SetList>
              <SetRow
                icon="trash-outline"
                title={t('پاک‌سازی تاریخچه پخش اخیر', 'Clear recently played history')}
                onPress={() => {
                  void clearRecentHistory().then(() => {
                    setStatusNotice(t('تاریخچه پخش اخیر پاک شد.', 'Recent play history cleared.'));
                  });
                }}
                last
              />
            </SetList>
          </Group>

          {/* درباره */}
          <Group title={t('درباره', 'About')}>
            <SetList>
              <SetRow
                icon="information-circle-outline"
                title={t('دربارهٔ کانژه', 'About Kanzhe')}
                sub={`${t('نسخهٔ', 'Version')} ${num(String(CURRENT_ANDROID_VERSION_NAME ?? ''))}`}
                last
              />
              <SetRow
                icon="refresh-outline"
                title={checkingUpdate ? t('در حال بررسی بروزرسانی…', 'Checking for updates…') : t('بررسی بروزرسانی', 'Check for updates')}
                sub={`${t('نسخهٔ فعلی', 'Current version')} ${num(String(CURRENT_ANDROID_VERSION_NAME ?? ''))}`}
                onPress={checkingUpdate ? undefined : () => { void checkForUpdate(); }}
                last
              />
            </SetList>
            {updateUrl ? (
              <ActionBtn
                variant="accent"
                block
                icon="download-outline"
                label={t('دانلود نسخهٔ جدید APK', 'Download new APK')}
                onPress={() => { void Linking.openURL(updateUrl); }}
              />
            ) : null}
          </Group>

          <Text style={{ color: theme.muted, fontSize: 10, textAlign: 'center', marginTop: 2 }}>
            {t('رادیو کانژه', 'Kanzhe Radio')} · {t('نسخهٔ', 'v')} {num(String(CURRENT_ANDROID_VERSION_NAME ?? ''))}
          </Text>
      </ScrollView>
    </View>
  );
}

function ThemePill({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  const { theme } = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected: Boolean(active) }}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 40,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 10,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? theme.fg : theme.border,
        backgroundColor: active ? theme.fg : theme.card,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ fontFamily: FONT.bold, fontSize: 11, color: active ? theme.bg : theme.fg }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}
