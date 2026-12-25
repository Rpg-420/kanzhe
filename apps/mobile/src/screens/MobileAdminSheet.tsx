/**
 * Mobile Admin Console — URL import, discography crawl, health jobs, approvals
 * and site branding control from a phone.
 *
 * Editorial Utility: prototype admin screen with a warn banner, a 2-column stat
 * grid, grouped collapsible job sections and approval rows. Only real endpoint
 * data is shown — no sample users or invented counters.
 */
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '../ui/Icon';
import { apiUrl } from '../config';
import { directionStyle, inputTextStyle, useAppLang } from '../i18n';
import { normalizePersian, toPersianDigits } from '../persian';
import { useAppTheme } from '../theme';
import { ActionBtn, CardBox, Pill, ScreenHead, SetList, SetRow } from '../ui/proto';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';
import { authHeader } from '../api';

interface ApprovalItem {
  id: string;
  kind?: string;
  status?: string;
  resourceId?: string;
  requestedBy?: string;
}

export function MobileAdminSheet({
  visible,
  token,
  onClose,
  onCatalogUpdated,
}: {
  visible: boolean;
  token: string | null;
  onClose: () => void;
  onCatalogUpdated?: () => void;
}) {
  const { theme } = useAppTheme();
  const { isRTL, alignStart } = useAppLang();
  const [importUrl, setImportUrl] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const [importArtist, setImportArtist] = useState('');
  const [channelUrl, setChannelUrl] = useState('');
  const [crawlArtist, setCrawlArtist] = useState('');
  const [siteName, setSiteName] = useState('');
  const [tagline, setTagline] = useState('');
  const [totalPlays, setTotalPlays] = useState<number | null>(null);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [openGroup, setOpenGroup] = useState('crawl');

  useEffect(() => {
    if (!visible || !token) return;
    const headers = { ...authHeader(token) };
    void fetch(apiUrl('/api/v1/admin/branding'), { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { branding?: { brandName?: string; siteName?: string; tagline?: string } } | null) => {
        if (d?.branding) {
          setSiteName(d.branding.brandName ?? d.branding.siteName ?? '');
          setTagline(d.branding.tagline ?? '');
        }
      })
      .catch(() => {});

    void fetch(apiUrl('/api/v1/admin/analytics'), { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { totalPlays?: number; totals?: { plays?: number } } | null) => {
        const plays = d?.totals?.plays ?? d?.totalPlays;
        if (typeof plays === 'number') setTotalPlays(plays);
      })
      .catch(() => {});

    void fetch(apiUrl('/api/v1/admin/approvals?status=PENDING'), { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { items?: ApprovalItem[]; approvals?: ApprovalItem[] } | null) => {
        const list = d?.items ?? d?.approvals;
        if (Array.isArray(list)) setApprovals(list);
      })
      .catch(() => {});
  }, [visible, token]);

  async function decideApproval(id: string, decision: 'approve' | 'reject') {
    if (!token) return;
    try {
      const res = await fetch(apiUrl(`/api/v1/admin/approvals/${encodeURIComponent(id)}/${decision}`), {
        method: 'POST',
        headers: { ...authHeader(token) },
      });
      if (res.ok) {
        setApprovals((prev) => prev.filter((a) => a.id !== id));
        setMsg(decision === 'approve' ? 'درخواست تأیید شد' : 'درخواست رد شد');
      }
    } catch { /* ignore */ }
  }

  async function submitImportUrl() {
    const streamUrl = importUrl.trim();
    const title = importTitle.trim();
    const artistName = importArtist.trim();
    if (!streamUrl || !title || !artistName || !token) {
      setMsg('عنوان، نام هنرمند و لینک استریم هر سه لازم هستند');
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/tracks/import-url'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeader(token),
        },
        body: JSON.stringify({ title, artistName, streamUrl }),
      });
      if (res.ok) {
        setMsg('آهنگ از لینک با موفقیت ایمپورت شد');
        setImportUrl('');
        setImportTitle('');
        setImportArtist('');
        onCatalogUpdated?.();
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(d.error ?? 'ایمپورت لینک ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    } finally {
      setBusy(false);
    }
  }

  async function saveBranding() {
    if (!token) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/admin/branding'), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeader(token),
        },
        body: JSON.stringify({ brandName: siteName.trim(), tagline: tagline.trim() }),
      });
      setMsg(res.ok ? 'تنظیمات برندینگ ذخیره شد' : 'ذخیره برندینگ ناموفق بود');
    } catch {
      setMsg('خطا در اتصال به سرور');
    } finally {
      setBusy(false);
    }
  }

  async function crawlArtistDiscography() {
    const artist = crawlArtist.trim();
    if (!artist || !token) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/discover/import-artist'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeader(token),
        },
        body: JSON.stringify({ artist, albumLimit: 3, songLimit: 8 }),
      });
      if (res.ok) {
        const d = (await res.json()) as { imported?: number; smartPlaylists?: number };
        setMsg(`دیسکوگرافی «${artist}» جمع‌آوری شد (${toPersianDigits(d.imported ?? 0)} جدید، ${toPersianDigits(d.smartPlaylists ?? 0)} پلی‌لیست هوشمند)`);
        setCrawlArtist('');
        onCatalogUpdated?.();
      } else {
        setMsg('خزش هنرمند ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    } finally {
      setBusy(false);
    }
  }

  async function refreshSmartPlaylists() {
    if (!token) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/admin/playlists/auto-smart'), {
        method: 'POST',
        headers: { ...authHeader(token) },
      });
      if (res.ok) {
        const d = (await res.json()) as { generated?: number };
        setMsg(`${toPersianDigits(d.generated ?? 0)} پلی‌لیست هوشمند ساخته و به‌روزرسانی شد`);
      } else {
        setMsg('به‌روزرسانی پلی‌لیست‌های هوشمند ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    } finally {
      setBusy(false);
    }
  }

  async function backfillLyrics() {
    if (!token) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/admin/lyrics/backfill'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader(token) },
        body: JSON.stringify({ limit: 25 }),
      });
      if (res.ok) {
        const d = (await res.json()) as { updated?: number; scanned?: number };
        setMsg(`${toPersianDigits(d.updated ?? 0)} متن همگام از ${toPersianDigits(d.scanned ?? 0)} قطعه تکمیل شد`);
      } else {
        setMsg('تکمیل متن همگام ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    } finally {
      setBusy(false);
    }
  }

  async function crawlYoutubeChannel() {
    const url = channelUrl.trim();
    if (!url || !token) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/discover/import-channel'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeader(token),
        },
        body: JSON.stringify({ url, limit: 20 }),
      });
      if (res.ok) {
        const d = (await res.json()) as { imported?: number; skipped?: number };
        setMsg(`آرشیو کانال ایمپورت شد (${toPersianDigits(d.imported ?? 0)} جدید، ${toPersianDigits(d.skipped ?? 0)} تکراری)`);
        setChannelUrl('');
        onCatalogUpdated?.();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(err.error ?? 'ایمپورت کانال ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    } finally {
      setBusy(false);
    }
  }

  const inputStyle = {
    minHeight: 44,
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: theme.fg,
    fontFamily: FONT.regular,
    fontSize: 12.5,
    ...inputTextStyle(isRTL),
  } as const;

  const inputLtr = {
    ...inputStyle,
    ...inputTextStyle(false),
  } as const;

  const helperText = {
    fontFamily: FONT.regular,
    fontSize: 10.5,
    lineHeight: 17,
    color: theme.muted,
    textAlign: alignStart,
  } as const;

  // One collapsible section per job family: the console opens on a short,
  // scannable list instead of an endless stack of identical full-width
  // buttons, and the health tools no longer hide inside the crawler card.
  const renderSection = (
    id: string,
    title: string,
    icon: keyof typeof Ionicons.glyphMap,
    children: React.ReactNode,
  ) => {
    const open = openGroup === id;
    return (
      <View style={{ gap: 8 }} key={id}>
        <SetList>
          <SetRow
            icon={icon}
            title={title}
            onPress={() => setOpenGroup(open ? '' : id)}
            last
            accessibilityLabel={title}
            right={
              <Ionicons
                name={open ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={theme.muted}
              />
            }
          />
        </SetList>
        {open ? <CardBox style={{ gap: 10 }}>{children}</CardBox> : null}
      </View>
    );
  };

  const statCard = (
    icon: keyof typeof Ionicons.glyphMap,
    label: string,
    value: string,
    hint: string,
  ) => (
    <View
      style={{
        flex: 1,
        padding: 11,
        borderRadius: 13,
        backgroundColor: theme.card,
        borderWidth: 1,
        borderColor: theme.border,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <Ionicons name={icon} size={12} color={theme.accentText} />
        <Text style={{ fontFamily: FONT.regular, fontSize: 10, color: theme.muted, textAlign: alignStart }} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <Text
        style={{
          fontFamily: FONT.black,
          fontSize: 18,
          color: theme.fg,
          marginTop: 3,
          fontVariant: ['tabular-nums'],
          textAlign: alignStart,
        }}
      >
        {value}
      </Text>
      <Text
        style={{ fontFamily: FONT.regular, fontSize: 9.5, color: theme.muted, marginTop: 1, textAlign: alignStart }}
        numberOfLines={1}
      >
        {hint}
      </Text>
    </View>
  );

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[directionStyle(isRTL), { flex: 1, backgroundColor: theme.bg, paddingTop: safeTopInset(SPACE.xs) }]}>
        <View style={{ paddingHorizontal: GUTTER }}>
          <ScreenHead
            title="پنل مدیر"
            sub="ابزارها و تأییدها"
            onBack={onClose}
            actions={<Pill label="مدیر" icon="shield-checkmark-outline" />}
          />
        </View>

        <ScrollView
          contentContainerStyle={{ padding: GUTTER, paddingTop: 14, gap: 14, paddingBottom: 36 }}
          showsVerticalScrollIndicator={false}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: 8,
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderRadius: 11,
              backgroundColor: theme.accentSoft,
              borderWidth: 1,
              borderColor: theme.accent,
            }}
          >
            <Ionicons name="information-circle-outline" size={16} color={theme.accentText} />
            <Text
              style={{
                flex: 1,
                fontFamily: FONT.semi,
                fontSize: 11.5,
                lineHeight: 19,
                color: theme.accentText,
                textAlign: alignStart,
              }}
            >
              این بخش فقط برای مدیران است؛ تغییرات این‌جا روی کل کاتالوگ و کاربران اعمال می‌شود.
            </Text>
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            {statCard(
              'play-circle-outline',
              'پخش ثبت‌شده',
              totalPlays !== null ? toPersianDigits(totalPlays) : '—',
              'مجموع شنیدن‌ها',
            )}
            {statCard(
              'checkmark-done-outline',
              'در انتظار تأیید',
              toPersianDigits(approvals.length),
              approvals.length > 0 ? 'نیازمند بررسی' : 'صف خالی است',
            )}
          </View>

          {msg ? (
            <View
              style={{
                backgroundColor: theme.accentSoft,
                borderWidth: 1,
                borderColor: theme.accent,
                borderRadius: 11,
                paddingVertical: 10,
                paddingHorizontal: 12,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT.semi,
                  fontSize: 11.5,
                  lineHeight: 18,
                  color: theme.accentText,
                  textAlign: alignStart,
                }}
              >
                {msg}
              </Text>
            </View>
          ) : null}

          {busy ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ActivityIndicator size="small" color={theme.accent} />
              <Text style={helperText}>در حال کار…</Text>
            </View>
          ) : null}

          {renderSection('crawl', 'جذب هنرمند و پلی‌لیست هوشمند', 'sparkles-outline', (
            <>
              <TextInput
                style={inputStyle}
                placeholder="نام هنرمند (فارسی یا فینگلیش)..."
                placeholderTextColor={theme.placeholder}
                value={crawlArtist}
                onChangeText={setCrawlArtist}
                accessibilityLabel="نام هنرمند"
              />
              <ActionBtn
                variant="primary"
                block
                icon="sparkles-outline"
                label="جمع‌آوری دیسکوگرافی + پلی‌لیست هوشمند"
                onPress={() => void crawlArtistDiscography()}
              />
              <ActionBtn
                variant="ghost"
                block
                icon="refresh-outline"
                label="به‌روزرسانی پلی‌لیست‌های هوشمند"
                onPress={() => void refreshSmartPlaylists()}
              />
            </>
          ))}

          {renderSection('health', 'سلامت و تکمیل کاتالوگ', 'medkit-outline', (
            <>
              <ActionBtn
                variant="ghost"
                block
                icon="document-text-outline"
                label="تکمیل خودکار متن همگام (LRCLIB)"
                onPress={() => void backfillLyrics()}
              />
              <ActionBtn
                variant="ghost"
                block
                icon="medkit-outline"
                label="اسکنر لینک‌های خراب"
                onPress={() => {
                  if (!token) return;
                  setBusy(true);
                  void fetch(apiUrl('/api/v1/admin/health/broken-links'), { headers: { ...authHeader(token) } })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d: { checked?: number; broken?: Array<{ title: string }> } | null) => {
                      if (d) setMsg(`بررسی ${toPersianDigits(d.checked ?? 0)} ترک: ${toPersianDigits(d.broken?.length ?? 0)} لینک خراب یافت شد`);
                    })
                    .catch(() => setMsg('خطا در بررسی لینک‌ها'))
                    .finally(() => setBusy(false));
                }}
              />
              <ActionBtn
                variant="ghost"
                block
                icon="image-outline"
                label="تکمیل کاورهای باکیفیت (HD)"
                onPress={() => {
                  if (!token) return;
                  setBusy(true);
                  void fetch(apiUrl('/api/v1/admin/health/enrich-covers'), { method: 'POST', headers: { ...authHeader(token) } })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d: { scanned?: number; updated?: number } | null) => {
                      if (d) setMsg(`تکمیل کاور HD: ${toPersianDigits(d.updated ?? 0)} از ${toPersianDigits(d.scanned ?? 0)} ترک به‌روزرسانی شد`);
                    })
                    .catch(() => setMsg('خطا در تکمیل کاورها'))
                    .finally(() => setBusy(false));
                }}
              />
            </>
          ))}

          {renderSection('import', 'ایمپورت کانال و لینک مستقیم', 'cloud-upload-outline', (
            <>
              <TextInput
                style={inputLtr}
                placeholder="https://www.youtube.com/channel/..."
                placeholderTextColor={theme.placeholder}
                value={channelUrl}
                onChangeText={setChannelUrl}
                autoCapitalize="none"
                accessibilityLabel="آدرس کانال"
              />
              <ActionBtn
                variant="primary"
                block
                icon="logo-youtube"
                label="جمع‌آوری آرشیو کانال / پلی‌لیست"
                onPress={() => void crawlYoutubeChannel()}
              />
              <TextInput
                style={inputStyle}
                placeholder="عنوان قطعه..."
                placeholderTextColor={theme.placeholder}
                value={importTitle}
                onChangeText={setImportTitle}
                accessibilityLabel="عنوان قطعه"
              />
              <TextInput
                style={inputStyle}
                placeholder="نام هنرمند..."
                placeholderTextColor={theme.placeholder}
                value={importArtist}
                onChangeText={setImportArtist}
                accessibilityLabel="نام هنرمند"
              />
              <TextInput
                style={inputLtr}
                placeholder="لینک مستقیم فایل صوتی (MP3 / M4A)..."
                placeholderTextColor={theme.placeholder}
                value={importUrl}
                onChangeText={setImportUrl}
                autoCapitalize="none"
                accessibilityLabel="لینک فایل صوتی"
              />
              <ActionBtn
                variant="primary"
                block
                icon="cloud-upload-outline"
                label="ایمپورت به کاتالوگ"
                onPress={() => void submitImportUrl()}
              />
            </>
          ))}

          {renderSection('approvals', 'تأییدها و آمار', 'checkmark-done-outline', (
            <>
              {approvals.length === 0 ? (
                <Text style={helperText}>درخواستی در انتظار تأیید نیست</Text>
              ) : (
                approvals.slice(0, 8).map((item, index, list) => (
                  <View
                    key={item.id}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 9,
                      paddingVertical: 9,
                      paddingHorizontal: 2,
                      borderBottomWidth: index === list.length - 1 ? 0 : StyleSheet.hairlineWidth,
                      borderBottomColor: theme.border,
                    }}
                  >
                    <View
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 999,
                        backgroundColor: theme.surfaceElevated,
                        borderWidth: 1,
                        borderColor: theme.border,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ionicons name="shield-checkmark-outline" size={16} color={theme.accentText} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        style={{ fontFamily: FONT.bold, fontSize: 11.5, color: theme.fg, textAlign: alignStart }}
                        numberOfLines={1}
                      >
                        {normalizePersian(item.kind ?? 'درخواست')}
                      </Text>
                      {item.resourceId ? (
                        <Text
                          style={{
                            fontFamily: FONT.regular,
                            fontSize: 9.5,
                            color: theme.muted,
                            writingDirection: 'ltr',
                            textAlign: 'left',
                          }}
                          numberOfLines={1}
                        >
                          {item.resourceId.slice(0, 12)}
                        </Text>
                      ) : null}
                    </View>
                    <Pressable
                      onPress={() => void decideApproval(item.id, 'approve')}
                      style={({ pressed }) => ({
                        width: 44,
                        height: 44,
                        borderRadius: 999,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: theme.accent,
                        opacity: pressed ? 0.8 : 1,
                      })}
                      accessibilityRole="button"
                      accessibilityLabel="تأیید درخواست"
                    >
                      <Ionicons name="checkmark" size={18} color={theme.onAccent} />
                    </Pressable>
                    <Pressable
                      onPress={() => void decideApproval(item.id, 'reject')}
                      style={({ pressed }) => ({
                        width: 44,
                        height: 44,
                        borderRadius: 999,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: theme.danger,
                        opacity: pressed ? 0.8 : 1,
                      })}
                      accessibilityRole="button"
                      accessibilityLabel="رد درخواست"
                    >
                      <Ionicons name="close" size={18} color={theme.onAccent} />
                    </Pressable>
                  </View>
                ))
              )}
            </>
          ))}

          {renderSection('branding', 'برندینگ و نام اپ', 'pricetag-outline', (
            <>
              <TextInput
                style={inputStyle}
                placeholder="نام برند"
                placeholderTextColor={theme.placeholder}
                value={siteName}
                onChangeText={setSiteName}
                accessibilityLabel="نام برند"
              />
              <TextInput
                style={inputStyle}
                placeholder="شعار / توضیح کوتاه"
                placeholderTextColor={theme.placeholder}
                value={tagline}
                onChangeText={setTagline}
                accessibilityLabel="شعار برند"
              />
              <ActionBtn
                variant="primary"
                block
                icon="checkmark-circle-outline"
                label="ذخیره برندینگ"
                onPress={() => void saveBranding()}
              />
            </>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}
