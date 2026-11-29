/**
 * Mobile Admin Console — quick URL import & site branding control from mobile.
 */
import React, { useEffect, useMemo, useState } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import { apiUrl } from '../config';
import { useAppLang } from '../i18n';
import { normalizePersian, toPersianDigits } from '../persian';
import { useAppTheme, type Theme } from '../theme';

interface ApprovalItem {
  id: string;
  kind?: string;
  status?: string;
  targetId?: string;
  note?: string | null;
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
  const { rowDir, alignStart } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
  const [importUrl, setImportUrl] = useState('');
  const [channelUrl, setChannelUrl] = useState('');
  const [crawlArtist, setCrawlArtist] = useState('');
  const [siteName, setSiteName] = useState('');
  const [tagline, setTagline] = useState('');
  const [totalPlays, setTotalPlays] = useState<number | null>(null);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!visible || !token) return;
    const headers = { authorization: `Bearer ${token}` };
    void fetch(apiUrl('/api/v1/admin/branding'), { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { branding?: { siteName?: string; tagline?: string } } | null) => {
        if (d?.branding) {
          setSiteName(d.branding.siteName ?? '');
          setTagline(d.branding.tagline ?? '');
        }
      })
      .catch(() => {});

    void fetch(apiUrl('/api/v1/admin/analytics'), { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { totalPlays?: number } | null) => {
        if (typeof d?.totalPlays === 'number') setTotalPlays(d.totalPlays);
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
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setApprovals((prev) => prev.filter((a) => a.id !== id));
        setMsg(decision === 'approve' ? 'درخواست تأیید شد' : 'درخواست رد شد');
      }
    } catch { /* ignore */ }
  }

  async function submitImportUrl() {
    const url = importUrl.trim();
    if (!url || !token) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/tracks/import-url'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url }),
      });
      if (res.ok) {
        setMsg('آهنگ از لینک با موفقیت ایمپورت شد');
        setImportUrl('');
        onCatalogUpdated?.();
      } else {
        setMsg('ایمپورت لینک ناموفق بود');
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
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ siteName: siteName.trim(), tagline: tagline.trim() }),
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
          authorization: `Bearer ${token}`,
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
        headers: { authorization: `Bearer ${token}` },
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
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}` },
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
          authorization: `Bearer ${token}`,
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

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.topRow}>
          <Pressable onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Ionicons name="close" size={24} color={theme.fg} />
          </Pressable>
          <Text style={styles.heading}>مدیریت اپلیکیشن (Admin)</Text>
          <View style={{ width: 24 }} />
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {msg ? <Text style={styles.msg}>{msg}</Text> : null}
          {busy && <ActivityIndicator size="small" color={theme.accent} />}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>خزنده کامل هنرمند (آلبوم + تک‌آهنگ)</Text>
            <TextInput
              style={styles.input}
              placeholder="نام هنرمند (فارسی یا فینگلیش)..."
              placeholderTextColor={theme.placeholder}
              value={crawlArtist}
              onChangeText={setCrawlArtist}
            />
            <Pressable onPress={() => void crawlArtistDiscography()} style={styles.btn}>
              <Ionicons name="sparkles-outline" size={18} color={theme.onAccent} />
              <Text style={styles.btnText}>جمع‌آوری دیسکوگرافی + پلی‌لیست هوشمند</Text>
            </Pressable>
            <Pressable
              onPress={() => void refreshSmartPlaylists()}
              style={[styles.btn, { backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }]}
            >
              <Ionicons name="refresh-outline" size={18} color={theme.accent} />
              <Text style={[styles.btnText, { color: theme.accent }]}>به‌روزرسانی پلی‌لیست‌های هوشمند</Text>
            </Pressable>
            <Pressable
              onPress={() => void backfillLyrics()}
              style={[styles.btn, { backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }]}
            >
              <Ionicons name="document-text-outline" size={18} color={theme.accent} />
              <Text style={[styles.btnText, { color: theme.accent }]}>تکمیل خودکار متن همگام (LRCLIB)</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (!token) return;
                setBusy(true);
                void fetch(apiUrl('/api/v1/admin/health/broken-links'), { headers: { authorization: `Bearer ${token}` } })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d: { checked?: number; broken?: Array<{ title: string }> } | null) => {
                    if (d) setMsg(`بررسی ${toPersianDigits(d.checked ?? 0)} ترک: ${toPersianDigits(d.broken?.length ?? 0)} لینک خراب یافت شد`);
                  })
                  .catch(() => setMsg('خطا در بررسی لینک‌ها'))
                  .finally(() => setBusy(false));
              }}
              style={[styles.btn, { backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }]}
            >
              <Ionicons name="medkit-outline" size={18} color={theme.warning} />
              <Text style={[styles.btnText, { color: theme.warning }]}>اسکنر لینک‌های خراب</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (!token) return;
                setBusy(true);
                void fetch(apiUrl('/api/v1/admin/health/enrich-covers'), { method: 'POST', headers: { authorization: `Bearer ${token}` } })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d: { scanned?: number; updated?: number } | null) => {
                    if (d) setMsg(`تکمیل کاور HD: ${toPersianDigits(d.updated ?? 0)} از ${toPersianDigits(d.scanned ?? 0)} ترک به‌روزرسانی شد`);
                  })
                  .catch(() => setMsg('خطا در تکمیل کاورها'))
                  .finally(() => setBusy(false));
              }}
              style={[styles.btn, { backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }]}
            >
              <Ionicons name="image-outline" size={18} color={theme.accent} />
              <Text style={[styles.btnText, { color: theme.accent }]}>تکمیل کاورهای باکیفیت (HD)</Text>
            </Pressable>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>ایمپورت کانال یوتیوب / یوتیوب موزیک</Text>
            <TextInput
              style={styles.input}
              placeholder="https://www.youtube.com/channel/..."
              placeholderTextColor={theme.placeholder}
              value={channelUrl}
              onChangeText={setChannelUrl}
              autoCapitalize="none"
            />
            <Pressable onPress={() => void crawlYoutubeChannel()} style={styles.btn}>
              <Ionicons name="logo-youtube" size={18} color={theme.onAccent} />
              <Text style={styles.btnText}>جمع‌آوری آرشیو کانال / پلی‌لیست</Text>
            </Pressable>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>ایمپورت سریع آهنگ از لینک</Text>
            <TextInput
              style={styles.input}
              placeholder="لینک YouTube / SoundCloud / MP3..."
              placeholderTextColor={theme.placeholder}
              value={importUrl}
              onChangeText={setImportUrl}
              autoCapitalize="none"
            />
            <Pressable onPress={() => void submitImportUrl()} style={styles.btn}>
              <Ionicons name="cloud-upload-outline" size={18} color={theme.onAccent} />
              <Text style={styles.btnText}>ایمپورت به کاتالوگ</Text>
            </Pressable>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>آمار و صف تأییدها</Text>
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
                    {item.note ? <Text style={styles.statText}>{normalizePersian(item.note)}</Text> : null}
                  </View>
                  <Pressable onPress={() => void decideApproval(item.id, 'approve')} style={styles.okChip}>
                    <Ionicons name="checkmark" size={16} color={theme.onAccent} />
                  </Pressable>
                  <Pressable onPress={() => void decideApproval(item.id, 'reject')} style={styles.noChip}>
                    <Ionicons name="close" size={16} color={theme.fg} />
                  </Pressable>
                </View>
              ))
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>تنظیمات برندینگ و نام اپ</Text>
            <TextInput
              style={styles.input}
              placeholder="نام برند"
              placeholderTextColor={theme.placeholder}
              value={siteName}
              onChangeText={setSiteName}
            />
            <TextInput
              style={styles.input}
              placeholder="شعار / توضیح کوتاه"
              placeholderTextColor={theme.placeholder}
              value={tagline}
              onChangeText={setTagline}
            />
            <Pressable onPress={() => void saveBranding()} style={styles.btn}>
              <Ionicons name="checkmark-circle-outline" size={18} color={theme.onAccent} />
              <Text style={styles.btnText}>ذخیره برندینگ</Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg, paddingTop: 42 },
  topRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  heading: { color: theme.fg, fontSize: 16, fontWeight: '800' },
  content: { padding: 16, gap: 16 },
  msg: { color: theme.accent, fontSize: 13, fontWeight: '700', textAlign: alignStart },
  card: {
    backgroundColor: theme.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 14,
    gap: 10,
  },
  cardTitle: { color: theme.fg, fontSize: 14, fontWeight: '800', textAlign: alignStart },
  input: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: theme.fg,
    fontSize: 13,
    textAlign: alignStart,
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: theme.accent,
    paddingVertical: 12,
    borderRadius: 10,
  },
  btnText: { color: theme.onAccent, fontSize: 13, fontWeight: '800' },
  statText: { color: theme.muted, fontSize: 12, textAlign: alignStart },
  approvalRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: theme.border,
  },
  approvalTitle: { color: theme.fg, fontSize: 13, fontWeight: '700', textAlign: alignStart },
  okChip: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noChip: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: theme.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
