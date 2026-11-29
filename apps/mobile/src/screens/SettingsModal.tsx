/**
 * Comprehensive Mobile Settings Modal — Audio & Quality, Crossfade, Offline-Only,
 * Language, Storage/Cache management, and Account/Server controls.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { listDirectDownloads } from '../direct-downloads';
import { useAppLang } from '../i18n';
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
import { COLOR_PALETTES, useAppTheme, type Theme } from '../theme';

export interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
  me: { id: string; displayName: string; email?: string } | null;
  onChangeServer: () => void;
  onLogout: () => void;
}

const QUALITIES: AudioQuality[] = ['128', '192', '320'];
const CROSSFADES: CrossfadeSec[] = [0, 2, 4, 6];

export function SettingsModal({
  visible,
  onClose,
  me,
  onChangeServer,
  onLogout,
}: SettingsModalProps) {
  const { lang, setLang, rowDir, alignStart, num } = useAppLang();
  const { theme, mode, paletteId, setMode, setPaletteId } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [settings, setSettings] = useState<AppSettings>(() => getAppSettings());
  const [downloadBytes, setDownloadBytes] = useState(0);
  const [downloadCount, setDownloadCount] = useState(0);
  const [statusNotice, setStatusNotice] = useState('');
  const [kidPinInput, setKidPinInput] = useState('');

  useEffect(() => {
    void loadAppSettings().then(setSettings);
    return subscribeAppSettings(() => setSettings(getAppSettings()));
  }, []);

  useEffect(() => {
    if (!visible) return;
    setStatusNotice('');
    void listDirectDownloads().then((list) => {
      setDownloadCount(list.length);
      setDownloadBytes(list.reduce((sum, f) => sum + f.sizeBytes, 0));
    });
  }, [visible]);

  const fa = lang === 'fa';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: theme.bg }]}>
        <View style={[styles.header, { flexDirection: rowDir, borderBottomColor: theme.border }]}>
          <Text style={[styles.headerTitle, { color: theme.fg, textAlign: alignStart }]}>
            {fa ? 'تنظیمات اپلیکیشن' : 'App Settings'}
          </Text>
          <Pressable onPress={onClose} style={[styles.closeBtn, { backgroundColor: theme.card }]} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Ionicons name="close" size={22} color={theme.fg} />
          </Pressable>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {statusNotice ? (
            <Text style={[styles.notice, { textAlign: alignStart }]}>{statusNotice}</Text>
          ) : null}

          {/* Audio & Playback */}
          <Text style={[styles.sectionLabel, { textAlign: alignStart }]}>
            {fa ? 'صدا و کیفیت پخش' : 'Audio & Playback'}
          </Text>
          <View style={styles.card}>
            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { textAlign: alignStart }]}>
                {fa ? 'کیفیت پخش روی Wi-Fi' : 'Wi-Fi Audio Quality'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {QUALITIES.map((q) => (
                  <Pressable
                    key={q}
                    onPress={() => void updateAppSettings({ wifiQuality: q })}
                    style={[styles.chip, settings.wifiQuality === q && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, settings.wifiQuality === q && styles.chipTextActive]}>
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
                    style={[styles.chip, settings.cellularQuality === q && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, settings.cellularQuality === q && styles.chipTextActive]}>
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
                    style={[styles.chip, settings.crossfadeSec === sec && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, settings.crossfadeSec === sec && styles.chipTextActive]}>
                      {sec === 0 ? (fa ? 'خاموش' : 'Off') : `${num(sec)}s`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={[styles.switchRow, { flexDirection: rowDir }]}>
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
              />
            </View>

            <View style={styles.divider} />

            <View style={[styles.switchRow, { flexDirection: rowDir }]}>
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
              />
            </View>

            <View style={styles.divider} />

            <View style={[styles.switchRow, { flexDirection: rowDir }]}>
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
              />
            </View>
          </View>

          {/* Appearance, Themes & Color Palettes */}
          <Text style={[styles.sectionLabel, { color: theme.muted, textAlign: alignStart }]}>
            {fa ? 'تم، لایت/دارک مود و پالت رنگی' : 'Themes & Color Palettes'}
          </Text>
          <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { color: theme.fg, textAlign: alignStart }]}>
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
                    style={[
                      styles.chip,
                      { borderColor: theme.border, backgroundColor: theme.bg },
                      mode === item.key && { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        { color: theme.muted },
                        mode === item.key && { color: theme.accent, fontWeight: '800' },
                      ]}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={[styles.divider, { backgroundColor: theme.border }]} />

            <View style={styles.rowCol}>
              <Text style={[styles.rowTitle, { color: theme.fg, textAlign: alignStart }]}>
                {fa ? 'پالت رنگی برنامه' : 'Accent Color Palette'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                {COLOR_PALETTES.map((pal) => {
                  const active = paletteId === pal.id;
                  return (
                    <Pressable
                      key={pal.id}
                      onPress={() => setPaletteId(pal.id)}
                      style={[
                        styles.chip,
                        { flexDirection: rowDir, alignItems: 'center', gap: 6, borderColor: theme.border, backgroundColor: theme.bg },
                        active && { borderColor: pal.accent, backgroundColor: pal.accentSoft },
                      ]}
                    >
                      <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: pal.accent }} />
                      <Text style={[styles.chipText, { color: active ? pal.accent : theme.muted, fontWeight: active ? '800' : '600' }]}>
                        {fa ? pal.labelFa : pal.labelEn}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.divider, { backgroundColor: theme.border }]} />

            <View style={[styles.switchRow, { flexDirection: rowDir }]}>
              <Text style={[styles.rowTitle, { color: theme.fg, textAlign: alignStart }]}>
                {fa ? 'زبان برنامه' : 'App Language'}
              </Text>
              <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                <Pressable onPress={() => setLang('fa')} style={[styles.chip, lang === 'fa' && styles.chipActive]}>
                  <Text style={[styles.chipText, lang === 'fa' && styles.chipTextActive]}>فارسی</Text>
                </Pressable>
                <Pressable onPress={() => setLang('en')} style={[styles.chip, lang === 'en' && styles.chipActive]}>
                  <Text style={[styles.chipText, lang === 'en' && styles.chipTextActive]}>English</Text>
                </Pressable>
              </View>
            </View>
          </View>

          {/* Kid Mode PIN */}
          <Text style={[styles.sectionLabel, { color: theme.muted, textAlign: alignStart }]}>
            {fa ? 'حالت کودک و قفل پین' : 'Kid Mode PIN Lock'}
          </Text>
          <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <Text style={[styles.rowSub, { color: theme.muted, textAlign: alignStart }]}>
              {settings.kidPin
                ? (fa ? 'پین ۴ رقمی حالت کودک فعال است' : '4-digit Kid Mode PIN is active')
                : (fa ? 'برای محافظت از پروفایل بزرگسال، پین ۴ رقمی بگذارید' : 'Set a 4-digit PIN to lock adult profiles')}
            </Text>
            <View style={{ flexDirection: rowDir, gap: 8, alignItems: 'center' }}>
              <TextInput
                style={{
                  flex: 1,
                  backgroundColor: theme.bg,
                  borderWidth: 1,
                  borderColor: theme.border,
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  color: theme.fg,
                  fontSize: 13,
                  textAlign: alignStart,
                }}
                keyboardType="number-pad"
                maxLength={4}
                secureTextEntry
                placeholder={fa ? 'پین ۴ رقمی (مثلاً 1234)' : '4-digit PIN'}
                placeholderTextColor={theme.placeholder}
                value={kidPinInput}
                onChangeText={setKidPinInput}
              />
              <Pressable
                onPress={() => {
                  const clean = kidPinInput.trim();
                  if (/^\d{4}$/.test(clean)) {
                    void updateAppSettings({ kidPin: clean }).then(() => {
                      setKidPinInput('');
                      setStatusNotice(fa ? 'پین حالت کودک ذخیره شد.' : 'Kid Mode PIN saved.');
                    });
                  }
                }}
                style={{ backgroundColor: theme.accent, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10 }}
              >
                <Text style={{ color: theme.onAccent, fontSize: 12, fontWeight: '800' }}>
                  {fa ? 'ثبت پین' : 'Save'}
                </Text>
              </Pressable>
              {settings.kidPin && (
                <Pressable
                  onPress={() => {
                    void updateAppSettings({ kidPin: null }).then(() => {
                      setStatusNotice(fa ? 'پین حالت کودک حذف شد.' : 'Kid Mode PIN removed.');
                    });
                  }}
                  style={{ borderWidth: 1, borderColor: theme.danger, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 10 }}
                >
                  <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>
                    {fa ? 'حذف' : 'Clear'}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          {/* Storage & Cache */}
          <Text style={[styles.sectionLabel, { textAlign: alignStart }]}>
            {fa ? 'حافظه و تاریخچه' : 'Storage & History'}
          </Text>
          <View style={styles.card}>
            <View style={[styles.switchRow, { flexDirection: rowDir }]}>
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
              style={[styles.actionBtn, { flexDirection: rowDir }]}
            >
              <Ionicons name="trash-outline" size={18} color={theme.warning} />
              <Text style={[styles.actionBtnText, { color: theme.warning }]}>
                {fa ? 'پاک‌سازی تاریخچه پخش اخیر' : 'Clear Recently Played History'}
              </Text>
            </Pressable>
          </View>

          {/* Account & Server */}
          <Text style={[styles.sectionLabel, { textAlign: alignStart }]}>
            {fa ? 'حساب و سرور' : 'Account & Server'}
          </Text>
          <View style={styles.card}>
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
            <Pressable onPress={() => { onClose(); onChangeServer(); }} style={[styles.actionBtn, { flexDirection: rowDir }]}>
              <Ionicons name="server-outline" size={18} color={theme.fg} />
              <Text style={styles.actionBtnText}>{fa ? 'تغییر آدرس سرور' : 'Change Server URL'}</Text>
            </Pressable>
            {me && (
              <>
                <View style={styles.divider} />
                <Pressable onPress={() => { onClose(); onLogout(); }} style={[styles.actionBtn, { flexDirection: rowDir }]}>
                  <Ionicons name="log-out-outline" size={18} color={theme.danger} />
                  <Text style={[styles.actionBtnText, { color: theme.danger }]}>
                    {fa ? 'خروج از حساب کاربری' : 'Log Out'}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  root: { flex: 1 },
  header: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  headerTitle: { fontSize: 20, fontWeight: '800' },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flex: 1 },
  content: { padding: 16, gap: 12, paddingBottom: 36 },
  notice: {
    color: theme.accent,
    fontSize: 13,
    fontWeight: '600',
    backgroundColor: theme.accentSoft,
    padding: 10,
    borderRadius: 10,
  },
  sectionLabel: { color: theme.muted, fontSize: 12, fontWeight: '700', marginTop: 6 },
  card: {
    backgroundColor: theme.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 14,
    gap: 12,
  },
  rowCol: { gap: 8 },
  switchRow: { alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowTitle: { color: theme.fg, fontSize: 14, fontWeight: '700' },
  rowSub: { color: theme.muted, fontSize: 12, marginTop: 2 },
  chipRow: { gap: 8, flexWrap: 'wrap' },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.bg,
  },
  chipActive: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  chipText: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: theme.accent, fontWeight: '800' },
  divider: { height: 1, backgroundColor: theme.border },
  actionBtn: { alignItems: 'center', gap: 10, paddingVertical: 4 },
  actionBtnText: { color: theme.fg, fontSize: 14, fontWeight: '600' },
});
