/**
 * Mobile Admin Console — URL import, discography crawl, health jobs, approvals
 * and site branding control from a phone.
 *
 * Editorial Utility: one Card per job group, a shared 48px action button, and
 * approval rows with the same value/label hierarchy as the rest of the app.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiUrl } from '../config';
import { directionStyle, useAppLang } from '../i18n';
import { normalizePersian, toPersianDigits } from '../persian';
import { TOUCH_TARGET, useAppTheme, type Theme } from '../theme';
import { Card, Spinner, typeStyle } from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE, safeTopInset } from '../ui/tokens';
import { authHeader } from '../api';

interface ApprovalItem {
  id: string;
  kind?: string;
  status?: string;
  resourceId?: string;
  requestedBy?: string;
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg, paddingTop: safeTopInset(SPACE.xs) },
  topRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: GUTTER,
    paddingBottom: SPACE.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  heading: { ...typeStyle(TYPE.title), color: theme.fg, fontFamily: FONT.black },
  closeBtn: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: { padding: GUTTER, gap: SPACE.lg, paddingBottom: SPACE.xxxl },
  group: { gap: SPACE.sm },
  busyRow: { flexDirection: rowDir, alignItems: 'center', gap: SPACE.sm },
  msg: {
    ...typeStyle(TYPE.body),
    color: theme.accent,
    backgroundColor: theme.accentSoft,
    padding: SPACE.sm,
    borderRadius: RADIUS.sm,
    textAlign: alignStart,
  },
  cardTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg, textAlign: alignStart },
  input: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    minHeight: 44,
    color: theme.fg,
    ...typeStyle(TYPE.body),
    textAlign: alignStart,
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    backgroundColor: theme.accent,
    minHeight: TOUCH_TARGET,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.sm,
  },
  btnGhost: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
    minHeight: TOUCH_TARGET,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.sm,
  },
  btnText: { ...typeStyle(TYPE.bodyStrong), color: theme.onAccent, flex: 1, textAlign: alignStart },
  btnTextAccent: { ...typeStyle(TYPE.bodyStrong), color: theme.accent, flex: 1, textAlign: alignStart },
  btnTextWarning: { ...typeStyle(TYPE.bodyStrong), color: theme.warning, flex: 1, textAlign: alignStart },
  statText: { ...typeStyle(TYPE.caption), color: theme.muted, textAlign: alignStart },
  approvalRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: SPACE.sm,
    minHeight: 56,
    paddingVertical: SPACE.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.border,
  },
  approvalTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg, textAlign: alignStart },
  approvalBtn: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionHead: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: SPACE.sm,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.xs,
    minHeight: TOUCH_TARGET,
  },
  sectionTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg, textAlign: alignStart, flex: 1 },
  statRow: { flexDirection: rowDir, gap: SPACE.sm },
  statChip: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: SPACE.xs,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: RADIUS.pill,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
  },
  statChipText: { ...typeStyle(TYPE.caption), color: theme.fg, fontFamily: FONT.bold },
});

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
  const { isRTL, rowDir, alignStart } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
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

  // One collapsible section per job family: the console opens on a short,
  // scannable list instead of an endless stack of identical full-width
  // buttons, and the health tools no longer hide inside the crawler card.
  const renderSection = (
    id: string,
    title: string,
    icon: keyof typeof Ionicons.glyphMap,
    children: React.ReactNode,
  ) => (
    <View style={styles.group} key={id}>
      <Pressable
        onPress={() => setOpenGroup(openGroup === id ? '' : id)}
        style={styles.sectionHead}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: openGroup === id }}
      >
        <Ionicons name={icon} size={18} color={theme.accent} />
        <Text style={styles.sectionTitle}>{title}</Text>
        <Ionicons name={openGroup === id ? 'chevron-up' : 'chevron-down'} size={18} color={theme.muted} />
      </Pressable>
      {openGroup === id ? <Card style={styles.group}>{children}</Card> : null}
    </View>
  );

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, directionStyle(isRTL)]}>
        <View style={styles.topRow}>
          <Pressable
            onPress={onClose}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="بستن"
          >
            <Ionicons name="close" size={24} color={theme.fg} />
          </Pressable>
          <Text style={styles.heading}>مدیریت اپلیکیشن (Admin)</Text>
          <View style={{ width: TOUCH_TARGET }} />
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {msg ? <Text style={styles.msg}>{msg}</Text> : null}
          {busy && (
            <View style={styles.busyRow}>
              <Spinner />
              <Text style={styles.statText}>در حال کار…</Text>
            </View>
          )}

          <View style={styles.statRow}>
            <View style={styles.statChip}>
              <Ionicons name="play-circle-outline" size={15} color={theme.accent} />
              <Text style={styles.statChipText}>
                {totalPlays !== null ? toPersianDigits(totalPlays) : '—'} پخش ثبت‌شده
              </Text>
            </View>
            <View style={styles.statChip}>
              <Ionicons name="checkmark-done-outline" size={15} color={theme.warning} />
              <Text style={styles.statChipText}>{toPersianDigits(approvals.length)} در انتظار تأیید</Text>
            </View>
          </View>

          {renderSection('crawl', 'جذب هنرمند و پلی‌لیست هوشمند', 'sparkles-outline', (
            <>
              <TextInput
                style={styles.input}
                placeholder="نام هنرمند (فارسی یا فینگلیش)..."
                placeholderTextColor={theme.placeholder}
                value={crawlArtist}
                onChangeText={setCrawlArtist}
                accessibilityLabel="نام هنرمند"
              />
              <Pressable onPress={() => void crawlArtistDiscography()} style={styles.btn} accessibilityRole="button" accessibilityLabel="جمع‌آوری دیسکوگرافی">
                <Ionicons name="sparkles-outline" size={18} color={theme.onAccent} />
                <Text style={styles.btnText}>جمع‌آوری دیسکوگرافی + پلی‌لیست هوشمند</Text>
              </Pressable>
              <Pressable
                onPress={() => void refreshSmartPlaylists()}
                style={styles.btnGhost}
                accessibilityRole="button"
                accessibilityLabel="به‌روزرسانی پلی‌لیست‌های هوشمند"
              >
                <Ionicons name="refresh-outline" size={18} color={theme.accent} />
                <Text style={styles.btnTextAccent}>به‌روزرسانی پلی‌لیست‌های هوشمند</Text>
              </Pressable>
            </>
          ))}

          {renderSection('health', 'سلامت و تکمیل کاتالوگ', 'medkit-outline', (
            <>
              <Pressable
                onPress={() => void backfillLyrics()}
                style={styles.btnGhost}
                accessibilityRole="button"
                accessibilityLabel="تکمیل خودکار متن همگام"
              >
                <Ionicons name="document-text-outline" size={18} color={theme.accent} />
                <Text style={styles.btnTextAccent}>تکمیل خودکار متن همگام (LRCLIB)</Text>
              </Pressable>
              <Pressable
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
                style={styles.btnGhost}
                accessibilityRole="button"
                accessibilityLabel="اسکنر لینک‌های خراب"
              >
                <Ionicons name="medkit-outline" size={18} color={theme.warning} />
                <Text style={styles.btnTextWarning}>اسکنر لینک‌های خراب</Text>
              </Pressable>
              <Pressable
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
                style={styles.btnGhost}
                accessibilityRole="button"
                accessibilityLabel="تکمیل کاورهای باکیفیت"
              >
                <Ionicons name="image-outline" size={18} color={theme.accent} />
                <Text style={styles.btnTextAccent}>تکمیل کاورهای باکیفیت (HD)</Text>
              </Pressable>
            </>
          ))}

          {renderSection('import', 'ایمپورت کانال و لینک مستقیم', 'cloud-upload-outline', (
            <>
              <TextInput
                style={styles.input}
                placeholder="https://www.youtube.com/channel/..."
                placeholderTextColor={theme.placeholder}
                value={channelUrl}
                onChangeText={setChannelUrl}
                autoCapitalize="none"
                accessibilityLabel="آدرس کانال"
              />
              <Pressable onPress={() => void crawlYoutubeChannel()} style={styles.btn} accessibilityRole="button" accessibilityLabel="جمع‌آوری آرشیو کانال">
                <Ionicons name="logo-youtube" size={18} color={theme.onAccent} />
                <Text style={styles.btnText}>جمع‌آوری آرشیو کانال / پلی‌لیست</Text>
              </Pressable>
              <TextInput
                style={styles.input}
                placeholder="عنوان قطعه..."
                placeholderTextColor={theme.placeholder}
                value={importTitle}
                onChangeText={setImportTitle}
                accessibilityLabel="عنوان قطعه"
              />
              <TextInput
                style={styles.input}
                placeholder="نام هنرمند..."
                placeholderTextColor={theme.placeholder}
                value={importArtist}
                onChangeText={setImportArtist}
                accessibilityLabel="نام هنرمند"
              />
              <TextInput
                style={styles.input}
                placeholder="لینک مستقیم فایل صوتی (MP3 / M4A)..."
                placeholderTextColor={theme.placeholder}
                value={importUrl}
                onChangeText={setImportUrl}
                autoCapitalize="none"
                accessibilityLabel="لینک فایل صوتی"
              />
              <Pressable onPress={() => void submitImportUrl()} style={styles.btn} accessibilityRole="button" accessibilityLabel="ایمپورت به کاتالوگ">
                <Ionicons name="cloud-upload-outline" size={18} color={theme.onAccent} />
                <Text style={styles.btnText}>ایمپورت به کاتالوگ</Text>
              </Pressable>
            </>
          ))}

          {renderSection('approvals', 'تأییدها و آمار', 'checkmark-done-outline', (
            <>
              {totalPlays !== null && (
                <Text style={styles.statText}>مجموع پخش ثبت‌شده: {toPersianDigits(totalPlays)} بار</Text>
              )}
              {approvals.length === 0 ? (
                <Text style={styles.statText}>درخواستی در انتظار تأیید نیست</Text>
              ) : (
                approvals.slice(0, 8).map((item) => (
                  <View key={item.id} style={styles.approvalRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.approvalTitle}>{normalizePersian(item.kind ?? 'درخواست')}</Text>
                      {item.resourceId ? <Text style={styles.statText}>{item.resourceId.slice(0, 12)}</Text> : null}
                    </View>
                    <Pressable
                      onPress={() => void decideApproval(item.id, 'approve')}
                      style={[styles.approvalBtn, { backgroundColor: theme.accent }]}
                      accessibilityRole="button"
                      accessibilityLabel="تأیید درخواست"
                    >
                      <Ionicons name="checkmark" size={18} color={theme.onAccent} />
                    </Pressable>
                    <Pressable
                      onPress={() => void decideApproval(item.id, 'reject')}
                      style={[styles.approvalBtn, { backgroundColor: theme.danger }]}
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
                style={styles.input}
                placeholder="نام برند"
                placeholderTextColor={theme.placeholder}
                value={siteName}
                onChangeText={setSiteName}
                accessibilityLabel="نام برند"
              />
              <TextInput
                style={styles.input}
                placeholder="شعار / توضیح کوتاه"
                placeholderTextColor={theme.placeholder}
                value={tagline}
                onChangeText={setTagline}
                accessibilityLabel="شعار برند"
              />
              <Pressable onPress={() => void saveBranding()} style={styles.btn} accessibilityRole="button" accessibilityLabel="ذخیره برندینگ">
                <Ionicons name="checkmark-circle-outline" size={18} color={theme.onAccent} />
                <Text style={styles.btnText}>ذخیره برندینگ</Text>
              </Pressable>
            </>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}
