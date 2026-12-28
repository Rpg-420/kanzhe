/**
 * Profile sub-panels — «حساب کاربری»، «امنیت حساب» و «اعلان‌ها» — rendered inside
 * the profile tab when the listener taps one of the profile tiles or settings.
 *
 * Every field here talks to a real endpoint:
 *   PATCH  /api/v1/me/profile          (displayName, username)
 *   POST   /api/v1/me/totp/setup       (begin 2FA enrolment)
 *   POST   /api/v1/me/totp/confirm     (confirm 6-digit code)
 *   DELETE /api/v1/me/totp             (disable 2FA with password step-up)
 *   GET    /api/v1/me/sessions         (list active sessions)
 *   DELETE /api/v1/me/sessions/:id     (revoke a session)
 *   GET    /api/v1/notifications       (release radar of followed artists)
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Share,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '../ui/Icon';
import { formatJalaliNumeric } from '@kanzhe/core';
import type { Track } from '@kanzhe/core';
import { authHeader } from '../api';
import { absoluteUrl, apiUrl } from '../config';
import { birthDateToInput, formatBirthDate, parseBirthDateInput } from '../profile-meta';
import { inputTextStyle, useAppLang } from '../i18n';
import { normalizePersian } from '../persian';
import { useAppTheme } from '../theme';
import { Skeleton } from '../ui';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';
import {
  ActionBtn,
  CardBox,
  ChipRow,
  FilterChip,
  Pill,
  RoundBtn,
  ScreenHead,
  SetList,
  SetRow,
  Toggle,
} from '../ui/proto';
import type { Me } from '../features/authentication/useAuthSession';

type IonName = keyof typeof Ionicons.glyphMap;

/** `.meta-chip` — tiny chip used by the profile hero. */
export function MetaChip({
  icon,
  label,
  on,
}: {
  icon: IonName;
  label: string;
  on?: boolean;
}) {
  const { theme } = useAppTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: on ? theme.accentSoft : theme.surfaceElevated,
        borderWidth: 1,
        borderColor: on ? theme.accent : theme.border,
      }}
    >
      <Ionicons name={icon} size={11} color={on ? theme.accentText : theme.muted} />
      <Text style={{ fontFamily: FONT.semi, fontSize: 10, color: on ? theme.accentText : theme.muted }}>
        {label}
      </Text>
    </View>
  );
}

/** `.status-mini` — half-width status tile with icon, label and a detail line. */
function StatusMini({
  icon,
  label,
  detail,
  on,
}: {
  icon: IonName;
  label: string;
  detail?: string;
  on?: boolean;
}) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  return (
    <View
      style={{
        flexBasis: '47%',
        flexGrow: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 11,
        backgroundColor: on ? theme.accentSoft : theme.bg,
        borderWidth: 1,
        borderColor: on ? theme.accent : theme.border,
      }}
    >
      <Ionicons name={icon} size={14} color={on ? theme.accentText : theme.muted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          numberOfLines={1}
          style={{
            fontFamily: FONT.semi,
            fontSize: 10.5,
            color: on ? theme.accentText : theme.fg,
            textAlign: alignStart,
          }}
        >
          {label}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={{ fontFamily: FONT.regular, fontSize: 9, color: theme.muted, textAlign: alignStart }}>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** `.field` + `.input` — labelled input with muted label. */
function Field({
  label,
  value,
  onChangeText,
  placeholder,
  ltr,
  editable = true,
  keyboardType,
  secureTextEntry,
  maxLength,
  multiline,
}: {
  label: string;
  value: string;
  onChangeText?: (v: string) => void;
  placeholder?: string;
  ltr?: boolean;
  editable?: boolean;
  keyboardType?: 'default' | 'email-address' | 'number-pad';
  secureTextEntry?: boolean;
  maxLength?: number;
  multiline?: boolean;
}) {
  const { theme } = useAppTheme();
  const { lang, alignStart } = useAppLang();
  return (
    <View style={{ gap: 5 }}>
      <Text style={{ fontFamily: FONT.regular, fontSize: 11, color: theme.muted, textAlign: alignStart }}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        placeholder={placeholder}
        placeholderTextColor={theme.muted}
        keyboardType={keyboardType}
        secureTextEntry={secureTextEntry}
        maxLength={maxLength}
        multiline={multiline}
        textAlignVertical={multiline ? 'top' : 'center'}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          minHeight: multiline ? 88 : 44,
          paddingHorizontal: 12,
          paddingVertical: 9,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.border,
          backgroundColor: theme.bg,
          color: theme.fg,
          fontSize: 12.5,
          fontFamily: FONT.regular,
          ...inputTextStyle(!(ltr || lang === 'en')),
          opacity: editable ? 1 : 0.6,
        }}
      />
    </View>
  );
}

function PanelScroll({ children }: { children: React.ReactNode }) {
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        paddingHorizontal: GUTTER,
        paddingTop: safeTopInset(SPACE.sm),
        paddingBottom: SPACE.xxl,
        gap: 12,
      }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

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

function Notice({ text, tone }: { text: string; tone: 'ok' | 'error' }) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  return (
    <Text
      style={{
        fontFamily: FONT.semi,
        fontSize: 11,
        lineHeight: 18,
        color: tone === 'error' ? theme.danger : theme.accentText,
        textAlign: alignStart,
      }}
    >
      {text}
    </Text>
  );
}

/* ─────────────────────────────── Account ─────────────────────────────── */

export function AccountPanel({
  token,
  me,
  onBack,
  onMeUpdated,
}: {
  token: string;
  me: Me;
  onBack: () => void;
  onMeUpdated: (user: Partial<Me>) => void;
}) {
  const { theme } = useAppTheme();
  const { lang, alignStart, rowDir } = useAppLang();
  const fa = lang === 'fa';
  const t = useCallback((a: string, b: string) => (fa ? a : b), [fa]);

  const [displayName, setDisplayName] = useState(me.displayName ?? '');
  const [username, setUsername] = useState(me.username ?? '');
  const [avatarUrl, setAvatarUrl] = useState(me.avatarUrl ?? '');
  const [birthDateInput, setBirthDateInput] = useState(() => birthDateToInput(me.birthDate));
  const [bio, setBio] = useState(me.bio ?? '');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [deleteHint, setDeleteHint] = useState(false);

  useEffect(() => {
    setDisplayName(me.displayName ?? '');
    setUsername(me.username ?? '');
    setAvatarUrl(me.avatarUrl ?? '');
    setBirthDateInput(birthDateToInput(me.birthDate));
    setBio(me.bio ?? '');
  }, [me.displayName, me.username, me.avatarUrl, me.birthDate, me.bio]);

  const save = useCallback(async () => {
    const name = displayName.trim();
    const user = username.trim().toLowerCase();
    if (!name) {
      setNotice({ text: t('نام نمایشی نمی‌تواند خالی باشد.', 'Display name cannot be empty.'), tone: 'error' });
      return;
    }
    if (user && !/^[a-z0-9._-]{3,32}$/.test(user)) {
      setNotice({
        text: t('نام کاربری باید ۳ تا ۳۲ نویسه و فقط شامل حروف لاتین کوچک، عدد، نقطه، خط تیره و زیرخط باشد.', 'Username must be 3–32 characters: lowercase Latin letters, digits, dot, dash or underscore.'),
        tone: 'error',
      });
      return;
    }
    const body: {
      displayName?: string;
      username?: string;
      avatarUrl?: string | null;
      birthDate?: string | null;
      bio?: string | null;
    } = {};
    if (name !== (me.displayName ?? '')) body.displayName = name;
    if (user && user !== (me.username ?? '')) body.username = user;
    const avatar = avatarUrl.trim();
    if (avatar && !/^https?:\/\//i.test(avatar)) {
      setNotice({ text: t('نشانی تصویر باید با http یا https شروع شود.', 'Image URL must start with http or https.'), tone: 'error' });
      return;
    }
    if (avatar !== (me.avatarUrl ?? '')) body.avatarUrl = avatar || null;
    const birthParsed = parseBirthDateInput(birthDateInput);
    if (!birthParsed.ok) {
      setNotice({ text: t('تاریخ تولد معتبر نیست؛ نمونهٔ درست: ۱۳۷۰/۰۶/۱۹', 'Invalid birth date; example: 1991/09/10 or 1370/06/19.'), tone: 'error' });
      return;
    }
    if ((birthParsed.iso ?? null) !== (me.birthDate ?? null)) body.birthDate = birthParsed.iso;
    const bioTrimmed = bio.trim();
    if (bioTrimmed.length > 300) {
      setNotice({ text: t('بیوگرافی حداکثر ۳۰۰ نویسه است.', 'Bio can be at most 300 characters.'), tone: 'error' });
      return;
    }
    if (bioTrimmed !== (me.bio ?? '')) body.bio = bioTrimmed || null;
    if (Object.keys(body).length === 0) {
      setNotice({ text: t('تغییری برای ذخیره نیست.', 'Nothing to save.'), tone: 'ok' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(apiUrl('/api/v1/me/profile'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeader(token) },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { user?: Partial<Me>; error?: string };
      if (!res.ok || !data.user) {
        setNotice({ text: data.error || t('ذخیرهٔ تغییرات انجام نشد.', 'Could not save changes.'), tone: 'error' });
        return;
      }
      onMeUpdated(data.user);
      setNotice({ text: t('اطلاعات حساب ذخیره شد.', 'Account details saved.'), tone: 'ok' });
    } catch {
      setNotice({ text: t('اتصال به سرور برقرار نشد.', 'Could not reach the server.'), tone: 'error' });
    } finally {
      setSaving(false);
    }
  }, [displayName, username, avatarUrl, birthDateInput, bio, me.displayName, me.username, me.avatarUrl, me.birthDate, me.bio, token, onMeUpdated, t]);

  const memberSince = me.createdAt ? formatJalaliNumeric(new Date(me.createdAt)) : null;

  return (
    <PanelScroll>
      <ScreenHead title={t('حساب کاربری', 'Account')} sub={t('اطلاعات پایهٔ حسابت', 'Your basic account details')} onBack={onBack} />

      <View
        style={{
          flexDirection: rowDir,
          alignItems: 'center',
          gap: 11,
          padding: 13,
          borderRadius: 16,
          backgroundColor: theme.card,
          borderWidth: 1,
          borderColor: theme.border,
        }}
      >
        <View
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.accentSoft,
            borderWidth: 1,
            borderColor: theme.accent,
            overflow: 'hidden',
          }}
        >
          {me.avatarUrl ? (
            <Image
              source={{ uri: absoluteUrl(me.avatarUrl) }}
              style={{ width: '100%', height: '100%' }}
              resizeMode="cover"
              accessibilityLabel={t('عکس پروفایل', 'Profile photo')}
            />
          ) : (
            <Text style={{ fontFamily: FONT.black, fontSize: 20, color: theme.accentText }}>
              {(me.displayName || '?').slice(0, 1).toUpperCase()}
            </Text>
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontFamily: FONT.black, fontSize: 14, color: theme.fg, textAlign: alignStart }}>
            {me.displayName}
          </Text>
          <Text numberOfLines={1} style={{ fontFamily: FONT.regular, fontSize: 10.5, color: theme.muted, marginTop: 2, textAlign: alignStart }}>
            {me.username ? `@${me.username}` : me.email ?? ''}
            {memberSince ? ` · ${t('عضو از', 'member since')} ${memberSince}` : ''}
          </Text>
        </View>
      </View>

      <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 7 }}>
        <StatusMini
          icon="phone-portrait-outline"
          label={me.phoneVerifiedAt ? t('موبایل تأیید شد', 'Phone verified') : t('موبایل تأیید نشده', 'Phone not verified')}
          detail={me.phone ?? t('شماره‌ای ثبت نشده', 'No number saved')}
          on={Boolean(me.phoneVerifiedAt)}
        />
        <StatusMini
          icon="mail-outline"
          label={me.email ? t('ایمیل ثبت شد', 'Email saved') : t('ایمیلی ثبت نشده', 'No email')}
          detail={me.email ?? '—'}
          on={Boolean(me.email)}
        />
        <StatusMini
          icon="shield-checkmark-outline"
          label={t('ورود دومرحله‌ای', 'Two-factor login')}
          detail={me.totpEnabled ? t('روشن', 'On') : t('خاموش', 'Off')}
          on={Boolean(me.totpEnabled)}
        />
        <StatusMini
          icon="star-outline"
          label={me.role === 'admin' ? t('مدیر', 'Admin') : t('عضو عادی', 'Regular member')}
          detail={me.role === 'admin' ? t('دسترسی مدیریتی', 'Admin access') : t('حساب رایگان', 'Free account')}
          on={me.role === 'admin'}
        />
      </View>

      <View style={{ gap: 10 }}>
        <Field label={t('نام نمایشی', 'Display name')} value={displayName} onChangeText={setDisplayName} maxLength={80} />
        <Field
          label={t('نام کاربری', 'Username')}
          value={username}
          onChangeText={(v) => setUsername(v.replace(/\s/g, ''))}
          placeholder="username"
          ltr
          maxLength={32}
        />
        <Field
          label={t('نشانی عکس پروفایل', 'Profile photo URL')}
          value={avatarUrl}
          onChangeText={setAvatarUrl}
          placeholder="https://…"
          ltr
          maxLength={2000}
        />
        <Text style={{ fontFamily: FONT.regular, fontSize: 10, color: theme.muted, textAlign: alignStart, marginTop: -4 }}>
          {me.googleLinked
            ? t('عکس حساب گوگل به‌طور خودکار گذاشته می‌شود؛ می‌توانی نشانی تصویر دیگری بدهی یا خالی کنی.', 'Your Google photo is filled automatically; you can replace it with another image URL or clear it.')
            : t('نشانی یک تصویر با http یا https بده تا به‌جای حرف اول نامت نمایش داده شود.', 'Paste an http/https image URL to show it instead of your initial.')}
        </Text>
        <Field
          label={t('تاریخ تولد (شمسی)', 'Birth date (Jalali)')}
          value={birthDateInput}
          onChangeText={setBirthDateInput}
          placeholder={fa ? '۱۳۷۰/۰۶/۱۹' : '1370/06/19'}
          maxLength={12}
        />
        <Text style={{ fontFamily: FONT.regular, fontSize: 10, color: theme.muted, textAlign: alignStart, marginTop: -4 }}>
          {t('به شکل سال/ماه/روز شمسی؛ مثلاً ۱۳۷۰/۰۶/۱۹. برای حذف، خالی بگذار.', 'Year/month/day in Jalali, e.g. 1370/06/19. Leave empty to clear.')}
        </Text>
        <Field
          label={t('بیوگرافی', 'Bio')}
          value={bio}
          onChangeText={setBio}
          placeholder={t('چند جمله دربارهٔ سلیقهٔ موسیقی‌ات…', 'A few words about your music taste…')}
          multiline
          maxLength={300}
        />
        <Field label={t('ایمیل', 'Email')} value={me.email ?? '—'} editable={false} ltr />
        <View style={{ gap: 5 }}>
          <Field label={t('شماره موبایل', 'Phone number')} value={me.phone ?? '—'} editable={false} ltr />
          <Text style={{ fontFamily: FONT.regular, fontSize: 10, color: theme.muted, textAlign: alignStart }}>
            {t('ایمیل و شمارهٔ موبایل از این صفحه تغییر نمی‌کنند.', 'Email and phone number cannot be changed from this screen.')}
          </Text>
        </View>
        {notice ? <Notice text={notice.text} tone={notice.tone} /> : null}
        <View style={{ flexDirection: rowDir, gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
          <ActionBtn
            variant="primary"
            icon={saving ? undefined : 'checkmark'}
            label={saving ? t('در حال ذخیره…', 'Saving…') : t('ذخیرهٔ تغییرات', 'Save changes')}
            onPress={() => { void save(); }}
            disabled={saving}
          />
        </View>
      </View>

      <Group title={t('حساب‌های متصل', 'Connected accounts')}>
        <SetList>
          <SetRow
            icon="logo-google"
            title={t('گوگل', 'Google')}
            sub={me.googleLinked ? t('متصل', 'Connected') : t('متصل نیست', 'Not connected')}
            right={me.googleLinked ? <Pill label={t('متصل', 'Connected')} icon="checkmark" /> : <Pill label={t('غیرفعال', 'Off')} tone="neutral" />}
            last
          />
          <SetRow
            icon="logo-github"
            title={t('گیت‌هاب', 'GitHub')}
            sub={me.githubLinked ? t('متصل', 'Connected') : t('متصل نیست', 'Not connected')}
            right={me.githubLinked ? <Pill label={t('متصل', 'Connected')} icon="checkmark" /> : <Pill label={t('غیرفعال', 'Off')} tone="neutral" />}
            last
          />
          <SetRow
            icon="paper-plane-outline"
            title={t('تلگرام', 'Telegram')}
            sub={me.telegramLinked ? t('متصل', 'Connected') : t('متصل نیست', 'Not connected')}
            right={me.telegramLinked ? <Pill label={t('متصل', 'Connected')} icon="checkmark" /> : <Pill label={t('غیرفعال', 'Off')} tone="neutral" />}
            last
          />
        </SetList>
      </Group>

      <View
        style={{
          gap: 8,
          padding: 14,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.danger,
          backgroundColor: theme.card,
        }}
      >
        <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
          <Ionicons name="close-circle-outline" size={17} color={theme.danger} />
          <Text style={{ fontFamily: FONT.bold, fontSize: 14, color: theme.danger, textAlign: alignStart }}>
            {t('حذف حساب', 'Delete account')}
          </Text>
        </View>
        <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
          {t(
            'با حذف حساب، کتابخانه، پلی‌لیست‌ها و سابقهٔ گوش دادن برای همیشه پاک می‌شود. این کار برگشت‌پذیر نیست.',
            'Deleting your account permanently erases your library, playlists and listening history. This cannot be undone.',
          )}
        </Text>
        <ActionBtn
          variant="ghost"
          label={t('درخواست حذف حساب', 'Request account deletion')}
          onPress={() => setDeleteHint(true)}
          style={{ borderColor: theme.danger, alignSelf: 'flex-start' }}
        />
        {deleteHint ? (
          <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.danger, textAlign: alignStart }}>
            {t(
              'برای حذف کامل حساب از طریق ایمیل با پشتیبانی سرور در تماس باش تا درخواستت بررسی و اعمال شود.',
              'Contact the server support by email to have your account deletion reviewed and applied.',
            )}
          </Text>
        ) : null}
      </View>
    </PanelScroll>
  );
}

/* ─────────────────────────────── Security ─────────────────────────────── */

type SessionRow = { id: string; createdAt: string; expiresAt: string };

export function SecurityPanel({
  token,
  me,
  onBack,
  onMeUpdated,
}: {
  token: string;
  me: Me;
  onBack: () => void;
  onMeUpdated: (user: Partial<Me>) => void;
}) {
  const { theme } = useAppTheme();
  const { lang, alignStart, num, rowDir } = useAppLang();
  const fa = lang === 'fa';
  const t = useCallback((a: string, b: string) => (fa ? a : b), [fa]);

  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [sessionsErr, setSessionsErr] = useState(false);
  const [busySession, setBusySession] = useState<string | null>(null);

  const [setupBusy, setSetupBusy] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [tfaMsg, setTfaMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePw, setDisablePw] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsErr(false);
    try {
      const res = await fetch(apiUrl('/api/v1/me/sessions'), { headers: { ...authHeader(token) } });
      if (!res.ok) throw new Error('failed');
      const data = (await res.json()) as { sessions?: SessionRow[] };
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
    } catch {
      setSessionsErr(true);
      setSessions([]);
    }
  }, [token]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const revokeSession = useCallback(
    async (id: string) => {
      setBusySession(id);
      try {
        const res = await fetch(apiUrl(`/api/v1/me/sessions/${encodeURIComponent(id)}`), {
          method: 'DELETE',
          headers: { ...authHeader(token) },
        });
        if (res.ok) setSessions((prev) => (prev ?? []).filter((s) => s.id !== id));
        else await loadSessions();
      } catch {
        // keep the list as-is; the next refresh will reconcile
      } finally {
        setBusySession(null);
      }
    },
    [token, loadSessions],
  );

  const startSetup = useCallback(async () => {
    setSetupBusy(true);
    setTfaMsg(null);
    try {
      const res = await fetch(apiUrl('/api/v1/me/totp/setup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader(token) },
        body: '{}',
      });
      const data = (await res.json().catch(() => ({}))) as { secret?: string; otpauthUri?: string; error?: string };
      if (!res.ok || !data.secret || !data.otpauthUri) {
        setTfaMsg({ text: data.error || t('شروع فعال‌سازی انجام نشد.', 'Could not start setup.'), tone: 'error' });
        return;
      }
      setSetup({ secret: data.secret, otpauthUri: data.otpauthUri });
      setCode('');
    } catch {
      setTfaMsg({ text: t('اتصال به سرور برقرار نشد.', 'Could not reach the server.'), tone: 'error' });
    } finally {
      setSetupBusy(false);
    }
  }, [token, t]);

  const confirmSetup = useCallback(async () => {
    const clean = code.trim();
    if (!/^\d{6}$/.test(clean)) {
      setTfaMsg({ text: t('کد ۶ رقمی را وارد کن.', 'Enter the 6-digit code.'), tone: 'error' });
      return;
    }
    setConfirmBusy(true);
    setTfaMsg(null);
    try {
      const res = await fetch(apiUrl('/api/v1/me/totp/confirm'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader(token) },
        body: JSON.stringify({ code: clean }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setTfaMsg({ text: data.error || t('کد نادرست است.', 'Incorrect code.'), tone: 'error' });
        return;
      }
      onMeUpdated({ totpEnabled: true });
      setSetup(null);
      setCode('');
      setTfaMsg({ text: t('ورود دومرحله‌ای روشن شد.', 'Two-factor login is on.'), tone: 'ok' });
    } catch {
      setTfaMsg({ text: t('اتصال به سرور برقرار نشد.', 'Could not reach the server.'), tone: 'error' });
    } finally {
      setConfirmBusy(false);
    }
  }, [code, token, onMeUpdated, t]);

  const disableTfa = useCallback(async () => {
    if (!disablePw) {
      setTfaMsg({ text: t('برای خاموش کردن، گذرواژهٔ حساب را وارد کن.', 'Enter your account password to turn it off.'), tone: 'error' });
      return;
    }
    setDisableBusy(true);
    setTfaMsg(null);
    try {
      const res = await fetch(apiUrl('/api/v1/me/totp'), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...authHeader(token) },
        body: JSON.stringify({ password: disablePw }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setTfaMsg({ text: data.error || t('خاموش کردن انجام نشد.', 'Could not disable 2FA.'), tone: 'error' });
        return;
      }
      onMeUpdated({ totpEnabled: false });
      setDisablePw('');
      setDisableOpen(false);
      setTfaMsg({ text: t('ورود دومرحله‌ای خاموش شد.', 'Two-factor login is off.'), tone: 'ok' });
    } catch {
      setTfaMsg({ text: t('اتصال به سرور برقرار نشد.', 'Could not reach the server.'), tone: 'error' });
    } finally {
      setDisableBusy(false);
    }
  }, [disablePw, token, onMeUpdated, t]);

  const tfaOn = Boolean(me.totpEnabled);

  return (
    <PanelScroll>
      <ScreenHead
        title={t('امنیت حساب', 'Account security')}
        sub={t(`حساب ${me.displayName} را ایمن نگه دار`, `Keep ${me.displayName}'s account safe`)}
        onBack={onBack}
      />

      <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 7 }}>
        <StatusMini icon="lock-closed-outline" label={t('گذرواژه', 'Password')} detail={t('فعال', 'Active')} on />
        <StatusMini
          icon="shield-checkmark-outline"
          label={t('ورود دومرحله‌ای', 'Two-factor login')}
          detail={tfaOn ? t('روشن', 'On') : t('خاموش', 'Off')}
          on={tfaOn}
        />
        <StatusMini
          icon="phone-portrait-outline"
          label={t('نشست‌های فعال', 'Active sessions')}
          detail={sessions ? `${num(sessions.length)} ${t('نشست', 'sessions')}` : '…'}
          on={(sessions?.length ?? 0) > 0}
        />
        <StatusMini
          icon="mail-outline"
          label={t('ایمیل بازیابی', 'Recovery email')}
          detail={me.email ? t('ثبت شده', 'Saved') : t('ثبت نشده', 'Missing')}
          on={Boolean(me.email)}
        />
      </View>

      <CardBox style={{ gap: 8, padding: 14 }}>
        <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
          <Ionicons name="key-outline" size={17} color={theme.accentText} />
          <Text style={{ fontFamily: FONT.bold, fontSize: 14, color: theme.fg, textAlign: alignStart }}>
            {t('گذرواژه', 'Password')}
          </Text>
        </View>
        <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
          {t(
            'گذرواژه را می‌توانی از مسیر «رمز را فراموش کردم» در صفحهٔ ورود با کد ایمیل بازیابی کنی. تغییر مستقیم گذرواژه از داخل حساب در دسترس نیست.',
            'You can reset your password through “Forgot password” on the sign-in screen using an email code. Changing the password directly from inside the account is not available.',
          )}
        </Text>
      </CardBox>

      <CardBox style={{ gap: 10, padding: 14 }}>
        <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
            <Ionicons name="shield-checkmark-outline" size={17} color={theme.accentText} />
            <Text style={{ fontFamily: FONT.bold, fontSize: 14, color: theme.fg, textAlign: alignStart }}>
              {t('ورود دومرحله‌ای (2FA)', 'Two-factor login (2FA)')}
            </Text>
          </View>
          <Toggle
            on={tfaOn}
            disabled={setupBusy || disableBusy}
            accessibilityLabel={t('ورود دومرحله‌ای', 'Two-factor login')}
            onChange={(next) => {
              setTfaMsg(null);
              if (next) {
                if (tfaOn) void startSetup();
                else void startSetup();
              } else {
                setSetup(null);
                setDisableOpen(true);
              }
            }}
          />
        </View>

        {!tfaOn && !setup ? (
          <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
            {t(
              'با روشن کردن ورود دومرحله‌ای، هنگام ورود روی دستگاه‌های جدید یک کد ۶ رقمی از برنامهٔ احراز هویت خواسته می‌شود.',
              'When two-factor login is on, new devices are asked for a 6-digit code from your authenticator app.',
            )}
          </Text>
        ) : null}

        {setupBusy ? <ActivityIndicator color={theme.accent} /> : null}

        {setup ? (
          <View style={{ gap: 8 }}>
            <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
              {t('۱. برنامهٔ احراز هویت را باز کن.\n۲. این کلید را دستی وارد کن یا نشانی زیر را در برنامه باز کن.\n۳. کد ۶ رقمی نمایش‌داده‌شده را وارد کن.', '1. Open your authenticator app.\n2. Enter this key manually or open the link below in the app.\n3. Type the 6-digit code shown.')}
            </Text>
            <View
              style={{
                flexDirection: rowDir,
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Text
                selectable
                style={{
                  flex: 1,
                  fontFamily: 'monospace',
                  fontSize: 11.5,
                  lineHeight: 20,
                  color: theme.fg,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.bg,
                  textAlign: 'left',
                }}
              >
                {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
              </Text>
              <ActionBtn
                variant="ghost"
                small
                icon="share-outline"
                label={t('اشتراک', 'Share')}
                onPress={() => { void Share.share({ message: `otpauth://totp/${encodeURIComponent(me.email ?? me.id)}?...\n${setup.secret}\n${setup.otpauthUri}` }); }}
              />
            </View>
            <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <TextInput
                value={code}
                onChangeText={(v) => setCode(v.replace(/[^\d]/g, '').slice(0, 6))}
                placeholder={fa ? '۱۲۳۴۵۶' : '123456'}
                placeholderTextColor={theme.muted}
                keyboardType="number-pad"
                maxLength={6}
                style={{
                  width: 132,
                  minHeight: 44,
                  textAlign: 'center',
                  letterSpacing: 4,
                  alignItems: 'center',
                  fontFamily: FONT.bold,
                  fontSize: 14,
                  color: theme.fg,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.bg,
                }}
              />
              <ActionBtn
                variant="primary"
                label={confirmBusy ? t('در حال فعال‌سازی…', 'Enabling…') : t('فعال‌سازی', 'Enable')}
                onPress={() => { void confirmSetup(); }}
                disabled={confirmBusy}
              />
            </View>
            <Text style={{ fontFamily: FONT.regular, fontSize: 10, lineHeight: 17, color: theme.muted, textAlign: alignStart }}>
              {t('کدهای پشتیبان را در جای امن نگه دار؛ اگر گوشی‌ات را گم کردی فقط با آن‌ها می‌توانی وارد شوی.', 'Keep your backup codes somewhere safe; if you lose your phone they are the only way back in.')}
            </Text>
          </View>
        ) : null}

        {tfaOn && !setup ? (
          <View style={{ gap: 8 }}>
            <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
              {t('ورود دومرحله‌ای برای این حساب روشن است.', 'Two-factor login is enabled for this account.')}
            </Text>
            {disableOpen ? (
              <View style={{ gap: 8 }}>
                <Field
                  label={t('گذرواژهٔ حساب برای خاموش کردن', 'Account password to disable')}
                  value={disablePw}
                  onChangeText={setDisablePw}
                  secureTextEntry
                  ltr
                />
                <View style={{ flexDirection: rowDir, gap: 8 }}>
                  <ActionBtn
                    variant="danger"
                    label={disableBusy ? t('در حال خاموش کردن…', 'Disabling…') : t('تأیید و خاموش کردن', 'Confirm and disable')}
                    onPress={() => { void disableTfa(); }}
                    disabled={disableBusy}
                    small
                  />
                  <ActionBtn variant="ghost" label={t('انصراف', 'Cancel')} onPress={() => { setDisableOpen(false); setDisablePw(''); }} small />
                </View>
              </View>
            ) : null}
          </View>
        ) : null}

        {tfaMsg ? <Notice text={tfaMsg.text} tone={tfaMsg.tone} /> : null}
      </CardBox>

      <CardBox style={{ gap: 10, padding: 14 }}>
        <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
            <Ionicons name="phone-portrait-outline" size={17} color={theme.accentText} />
            <Text style={{ fontFamily: FONT.bold, fontSize: 14, color: theme.fg, textAlign: alignStart }}>
              {t('نشست‌های فعال', 'Active sessions')}
            </Text>
          </View>
          {sessions ? <Pill label={`${num(sessions.length)} ${t('نشست', 'sessions')}`} tone="neutral" /> : null}
        </View>
        <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
          {t('دستگاه‌هایی که با حساب تو وارد شده‌اند. اگر دستگاهی را نمی‌شناسی، از آن خارج شو.', 'Devices signed in to your account. If you do not recognise one, sign it out.')}
        </Text>
        {sessions === null ? (
          <View style={{ gap: 7 }}>
            {[0, 1].map((i) => (
              <View key={i} style={{ height: 52, borderRadius: 11, backgroundColor: theme.surfaceElevated }} />
            ))}
          </View>
        ) : sessionsErr ? (
          <View style={{ gap: 8 }}>
            <Notice text={t('فهرست نشست‌ها دریافت نشد.', 'Could not load sessions.')} tone="error" />
            <ActionBtn variant="ghost" small label={t('تلاش دوباره', 'Retry')} onPress={() => { void loadSessions(); }} />
          </View>
        ) : sessions.length === 0 ? (
          <Text style={{ fontFamily: FONT.regular, fontSize: 11, color: theme.muted, textAlign: alignStart }}>
            {t('نشست فعالی پیدا نشد.', 'No active sessions found.')}
          </Text>
        ) : (
          <View style={{ gap: 7 }}>
            {sessions.slice(0, 6).map((s) => (
              <View
                key={s.id}
                style={{
                  flexDirection: rowDir,
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 9,
                  paddingHorizontal: 10,
                  paddingVertical: 9,
                  borderRadius: 11,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.bg,
                }}
              >
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 9,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: theme.card,
                      borderWidth: 1,
                      borderColor: theme.border,
                    }}
                  >
                    <Ionicons name="phone-portrait-outline" size={14} color={theme.muted} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontFamily: FONT.semi, fontSize: 11, color: theme.fg, textAlign: alignStart }}>
                      {t('نشست', 'Session')} {s.id.slice(0, 6)}
                    </Text>
                    <Text numberOfLines={1} style={{ fontFamily: FONT.regular, fontSize: 9.5, color: theme.muted, textAlign: alignStart }}>
                      {t('ورود', 'Signed in')} {formatJalaliNumeric(new Date(s.createdAt))} · {t('پایان', 'expires')} {formatJalaliNumeric(new Date(s.expiresAt))}
                    </Text>
                  </View>
                </View>
                <Pressable
                  onPress={() => { void revokeSession(s.id); }}
                  disabled={busySession === s.id}
                  accessibilityRole="button"
                  accessibilityLabel={t('بستن نشست', 'Sign out session')}
                  hitSlop={8}
                  style={({ pressed }) => ({ opacity: pressed || busySession === s.id ? 0.5 : 1, padding: 4 })}
                >
                  <Ionicons name="close" size={16} color={theme.muted} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </CardBox>
    </PanelScroll>
  );
}

/* ─────────────────────────────── Notifications ─────────────────────────────── */

type ApiNotification = {
  type: string;
  artistName?: string;
  credits?: string;
  title?: string;
  trackId?: string | null;
  coverUrl?: string | null;
  at?: string;
};

function relativeDay(iso: string | undefined, fa: boolean): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diff = Math.max(0, Date.now() - then);
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return fa ? 'همین حالا' : 'just now';
  if (hours < 24) return fa ? `${hours} ساعت پیش` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return fa ? 'دیروز' : 'yesterday';
  return fa ? `${days} روز پیش` : `${days}d ago`;
}

export function NotificationsPanel({
  token,
  onBack,
  tracks,
  onPlayTrack,
  onOpenArtist,
}: {
  token: string;
  onBack: () => void;
  tracks: Track[];
  onPlayTrack?: (track: Track, list?: Track[]) => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
}) {
  const { theme } = useAppTheme();
  const { lang, alignStart, num, rowDir } = useAppLang();
  const fa = lang === 'fa';
  const t = useCallback((a: string, b: string) => (fa ? a : b), [fa]);

  const [items, setItems] = useState<ApiNotification[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'music'>('all');
  const [read, setRead] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setError(false);
    try {
      const res = await fetch(apiUrl('/api/v1/notifications'), { headers: { ...authHeader(token) } });
      if (!res.ok) throw new Error('failed');
      const data = (await res.json()) as { notifications?: ApiNotification[]; note?: string };
      setItems(Array.isArray(data.notifications) ? data.notifications : []);
      setNote(typeof data.note === 'string' ? data.note : null);
    } catch {
      setError(true);
      setItems([]);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const keyOf = (n: ApiNotification, i: number) => `${n.trackId ?? n.title ?? 'n'}-${n.at ?? i}`;
  const unreadOf = (list: ApiNotification[]) => list.filter((n, i) => !read[keyOf(n, i)]).length;
  const unreadCount = items ? unreadOf(items) : 0;

  const visible = useMemo(() => {
    const list = items ?? [];
    return list.filter((n, i) => {
      if (filter === 'unread') return !read[keyOf(n, i)];
      if (filter === 'music') return n.type === 'release' || n.trackId !== undefined;
      return true;
    });
  }, [items, filter, read]);

  return (
    <PanelScroll>
      <ScreenHead
        title={t('اعلان‌ها', 'Notifications')}
        sub={
          unreadCount > 0
            ? t(`${num(unreadCount)} اعلان ناخوانده`, `${unreadCount} unread`)
            : t('همه خوانده شده', 'All caught up')
        }
        onBack={onBack}
        actions={
          <RoundBtn
            name="checkmark-done-outline"
            accessibilityLabel={t('خواندن همه', 'Mark all read')}
            disabled={!items || unreadCount === 0}
            onPress={() => {
              const next: Record<string, boolean> = {};
              (items ?? []).forEach((n, i) => { next[keyOf(n, i)] = true; });
              setRead(next);
            }}
          />
        }
      />

      <ChipRow>
        <FilterChip label={t('همه', 'All')} active={filter === 'all'} onPress={() => setFilter('all')} />
        <FilterChip label={t('نخوانده', 'Unread')} active={filter === 'unread'} onPress={() => setFilter('unread')} />
        <FilterChip label={t('پخش', 'Music')} active={filter === 'music'} onPress={() => setFilter('music')} />
      </ChipRow>

      {items === null ? (
        <View style={{ gap: 7 }}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={{ height: 74, borderRadius: 13, backgroundColor: theme.surfaceElevated }} />
          ))}
        </View>
      ) : error ? (
        <CardBox style={{ gap: 8 }}>
          <Notice text={t('دریافت اعلان‌ها انجام نشد.', 'Could not load notifications.')} tone="error" />
          <ActionBtn variant="ghost" small label={t('تلاش دوباره', 'Retry')} onPress={() => { void load(); }} />
        </CardBox>
      ) : visible.length === 0 ? (
        <CardBox style={{ gap: 6 }}>
          <Text style={{ fontFamily: FONT.semi, fontSize: 12.5, color: theme.fg, textAlign: alignStart }}>
            {t('اعلان تازه‌ای نداری', 'No new notifications')}
          </Text>
          <Text style={{ fontFamily: FONT.regular, fontSize: 11, lineHeight: 19, color: theme.muted, textAlign: alignStart }}>
            {note ||
              t(
                'هنرمندان محبوبت را دنبال کن تا انتشار تازه‌هایشان همین‌جا بیاید.',
                'Follow your favourite artists and their new releases will appear here.',
              )}
          </Text>
        </CardBox>
      ) : (
        <View style={{ gap: 7 }}>
          {visible.map((n, i) => {
            const key = keyOf(n, i);
            const unread = !read[key];
            const track = n.trackId ? tracks.find((x) => x.id === n.trackId) : undefined;
            const title = n.title
              ? t(`انتشار تازه: «${normalizePersian(n.title)}»`, `New release: “${n.title}”`)
              : t(`اثر تازه از ${normalizePersian(n.artistName ?? '')}`, `New from ${n.artistName ?? ''}`);
            const body = [n.artistName ? normalizePersian(n.artistName) : '', n.credits ? normalizePersian(n.credits) : '']
              .filter(Boolean)
              .join(' · ');
            return (
              <Pressable
                key={key}
                onPress={() => {
                  setRead((prev) => ({ ...prev, [key]: true }));
                  if (track && onPlayTrack) onPlayTrack(track, tracks);
                  else if (n.artistName && onOpenArtist) onOpenArtist(n.artistName);
                }}
                accessibilityRole="button"
                accessibilityLabel={title}
                style={({ pressed }) => ({
                  flexDirection: rowDir,
                  gap: 10,
                  paddingHorizontal: 11,
                  paddingVertical: 10,
                  borderRadius: 13,
                  borderWidth: 1,
                  borderColor: unread ? theme.accent : theme.border,
                  backgroundColor: unread ? theme.accentSoft : theme.card,
                  opacity: pressed ? 0.8 : 1,
                })}
              >
                <View
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: theme.surfaceElevated,
                    borderWidth: 1,
                    borderColor: theme.border,
                  }}
                >
                  <Ionicons name="musical-notes-outline" size={15} color={theme.accentText} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontFamily: FONT.bold, fontSize: 11.5, color: theme.fg, textAlign: alignStart }} numberOfLines={2}>
                    {title}
                  </Text>
                  {body ? (
                    <Text style={{ fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 17, color: theme.muted, marginTop: 2, textAlign: alignStart }} numberOfLines={2}>
                      {body}
                    </Text>
                  ) : null}
                  <Text style={{ fontFamily: FONT.regular, fontSize: 9.5, color: theme.muted, marginTop: 3, textAlign: alignStart }}>
                    {relativeDay(n.at, fa)}
                  </Text>
                </View>
                {unread ? (
                  <View style={{ width: 6, height: 6, borderRadius: 999, backgroundColor: theme.accent, marginTop: 4 }} />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}

      <Text style={{ fontFamily: FONT.regular, fontSize: 10, color: theme.muted, textAlign: 'center' }}>
        {t('اعلان‌های قدیمی‌تر پس از ۳۰ روز خودکار پاک می‌شوند.', 'Older notifications are cleared automatically after 30 days.')}
      </Text>
    </PanelScroll>
  );
}


/* ────────────────────────────── Pro dashboard ────────────────────────────── */

interface ProStats {
  windowDays: number;
  plays: number;
  minutes: number;
  uniqueTracks: number;
  uniqueArtists: number;
  topArtists: Array<{ name: string; plays: number; minutes: number }>;
  topTracks: Array<{ id: string; title: string; artistName: string; plays: number }>;
  byHour: number[];
  byDay: Array<{ date: string; plays: number }>;
}

interface ProSummary {
  streakDays: number;
  totalPlays: number;
  likesCount: number;
  playlistsCount: number;
  followsCount: number;
}

function formatHourRange(hour: number, fa: boolean): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const range = `${pad(hour)}:00–${pad((hour + 1) % 24)}:00`;
  if (!fa) return range;
  const digits = '۰۱۲۳۴۵۶۷۸۹';
  return range.replace(/[0-9]/g, (d) => digits[Number(d)] ?? d);
}

/**
 * Professional dashboard: profile completeness plus the listener's real
 * analytics from /api/v1/me/stats and /api/v1/me/dashboard.
 */
export function ProDashboardPanel({
  token,
  me,
  onBack,
  onOpenAccount,
}: {
  token: string;
  me: Me;
  onBack: () => void;
  onOpenAccount: () => void;
}) {
  const { theme } = useAppTheme();
  const { lang, alignStart, rowDir, num } = useAppLang();
  const fa = lang === 'fa';
  const t = useCallback((a: string, b: string) => (fa ? a : b), [fa]);
  const [stats, setStats] = useState<ProStats | null>(null);
  const [summary, setSummary] = useState<ProSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const headers = { ...authHeader(token) };
    void Promise.all([
      fetch(apiUrl('/api/v1/me/stats?days=30'), { headers })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(apiUrl('/api/v1/me/dashboard'), { headers })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ])
      .then(([statsData, summaryData]: [
        Partial<ProStats> | null,
        Partial<ProSummary> | null,
      ]) => {
        if (!active) return;
        if (statsData && typeof statsData.plays === 'number') {
          setStats({
            windowDays: typeof statsData.windowDays === 'number' ? statsData.windowDays : 30,
            plays: statsData.plays,
            minutes: typeof statsData.minutes === 'number' ? statsData.minutes : 0,
            uniqueTracks: typeof statsData.uniqueTracks === 'number' ? statsData.uniqueTracks : 0,
            uniqueArtists: typeof statsData.uniqueArtists === 'number' ? statsData.uniqueArtists : 0,
            topArtists: Array.isArray(statsData.topArtists) ? statsData.topArtists : [],
            topTracks: Array.isArray(statsData.topTracks) ? statsData.topTracks : [],
            byHour: Array.isArray(statsData.byHour) ? statsData.byHour : [],
            byDay: Array.isArray(statsData.byDay) ? statsData.byDay : [],
          });
        }
        if (summaryData && typeof summaryData.totalPlays === 'number') {
          setSummary({
            streakDays: boundingInt(summaryData.streakDays),
            totalPlays: summaryData.totalPlays,
            likesCount: boundingInt(summaryData.likesCount),
            playlistsCount: boundingInt(summaryData.playlistsCount),
            followsCount: boundingInt(summaryData.followsCount),
          });
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  const checklist = useMemo(() => [
    { ok: Boolean(me.displayName), label: t('نام نمایشی', 'Display name') },
    { ok: Boolean(me.username), label: t('نام کاربری', 'Username') },
    { ok: Boolean(me.avatarUrl), label: t('عکس پروفایل', 'Profile photo') },
    { ok: Boolean(me.birthDate), label: t('تاریخ تولد', 'Birth date') },
    { ok: Boolean(me.bio), label: t('بیوگرافی', 'Bio') },
    { ok: Boolean(me.phone && me.phoneVerifiedAt), label: t('تأیید شماره موبایل', 'Verified phone') },
    { ok: Boolean(me.totpEnabled), label: t('ورود دومرحله‌ای', 'Two-factor login') },
  ], [me.displayName, me.username, me.avatarUrl, me.birthDate, me.bio, me.phone, me.phoneVerifiedAt, me.totpEnabled, t]);

  const doneCount = checklist.filter((item) => item.ok).length;
  const percent = Math.round((doneCount / checklist.length) * 100);
  const peakHour = stats && stats.byHour.length > 0
    ? stats.byHour.reduce((best, value, hour, all) => (value > all[best]! ? hour : best), 0)
    : null;
  const peakPlays = stats && peakHour !== null ? stats.byHour[peakHour] ?? 0 : 0;
  const maxArtistPlays = stats && stats.topArtists.length > 0
    ? Math.max(1, ...stats.topArtists.map((a) => a.plays))
    : 1;

  const card = { backgroundColor: theme.card, borderColor: theme.border, borderWidth: 1, borderRadius: 16, padding: 13, gap: 9 } as const;

  return (
    <PanelScroll>
      <ScreenHead
        title={t('داشبورد حرفه‌ای', 'Pro dashboard')}
        sub={t('تکمیل پروفایل و آمار شنیدن تو', 'Profile completion and your listening stats')}
        onBack={onBack}
      />

      <View style={card}>
        <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ fontFamily: FONT.bold, fontSize: 13.5, color: theme.fg, textAlign: alignStart }}>
            {t('تکمیل پروفایل', 'Profile completion')}
          </Text>
          <Text style={{ fontFamily: FONT.black, fontSize: 13.5, color: theme.accentText }}>
            {num(percent)}٪
          </Text>
        </View>
        <View style={{ height: 8, borderRadius: 999, backgroundColor: theme.surfaceElevated, overflow: 'hidden' }}>
          <View style={{ width: `${Math.max(4, percent)}%`, height: '100%', backgroundColor: theme.accent, borderRadius: 999 }} />
        </View>
        <View style={{ gap: 6 }}>
          {checklist.map((item) => (
            <View key={item.label} style={{ flexDirection: rowDir, alignItems: 'center', gap: 7 }}>
              <Ionicons
                name={item.ok ? 'checkmark-circle' : 'ellipse-outline'}
                size={15}
                color={item.ok ? theme.accentText : theme.muted}
              />
              <Text style={{ fontFamily: FONT.regular, fontSize: 11.5, color: item.ok ? theme.fg : theme.muted, textAlign: alignStart }}>
                {item.label}
              </Text>
            </View>
          ))}
        </View>
        {percent < 100 ? (
          <ActionBtn
            variant="ghost"
            icon="create-outline"
            label={t('تکمیل در حساب کاربری', 'Complete in account')}
            onPress={onOpenAccount}
            style={{ alignSelf: 'flex-start' }}
          />
        ) : null}
      </View>

      {loading ? (
        <View style={card}>
          <Skeleton height={14} width="40%" />
          <Skeleton height={58} width="100%" radius={12} />
          <Skeleton height={14} width="55%" />
          <Skeleton height={90} width="100%" radius={12} />
        </View>
      ) : (
        <>
          <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 7 }}>
            {[
              { label: t('پخش ۳۰ روز', 'Plays · 30d'), value: num(stats?.plays ?? 0) },
              { label: t('دقیقه شنیدن', 'Minutes listened'), value: num(stats?.minutes ?? 0) },
              { label: t('قطعهٔ یکتا', 'Unique tracks'), value: num(stats?.uniqueTracks ?? 0) },
              { label: t('هنرمند یکتا', 'Unique artists'), value: num(stats?.uniqueArtists ?? 0) },
              { label: t('روز همراه', 'Day streak'), value: num(summary?.streakDays ?? 0) },
              { label: t('پسندیده', 'Liked'), value: num(summary?.likesCount ?? 0) },
              { label: t('پلی‌لیست', 'Playlists'), value: num(summary?.playlistsCount ?? 0) },
              { label: t('هنرمند دنبال‌شده', 'Following'), value: num(summary?.followsCount ?? 0) },
            ].map((item) => (
              <View
                key={item.label}
                style={{
                  flexGrow: 1,
                  flexBasis: '22%',
                  minWidth: 78,
                  padding: 10,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.card,
                  gap: 2,
                }}
              >
                <Text style={{ fontFamily: FONT.black, fontSize: 16, color: theme.fg, textAlign: alignStart }}>
                  {item.value}
                </Text>
                <Text numberOfLines={2} style={{ fontFamily: FONT.regular, fontSize: 9.5, color: theme.muted, textAlign: alignStart }}>
                  {item.label}
                </Text>
              </View>
            ))}
          </View>

          {peakHour !== null && peakPlays > 0 ? (
            <View style={[card, { flexDirection: rowDir, alignItems: 'center', gap: 9 }]}>
              <Ionicons name="time-outline" size={18} color={theme.accentText} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontFamily: FONT.bold, fontSize: 12, color: theme.fg, textAlign: alignStart }}>
                  {t('ساعت اوج گوش دادن', 'Peak listening hour')}
                </Text>
                <Text style={{ fontFamily: FONT.regular, fontSize: 10.5, color: theme.muted, textAlign: alignStart }}>
                  {t('بین', 'Between')} {formatHourRange(peakHour, fa)} · {num(peakPlays)} {t('پخش در ۳۰ روز گذشته', 'plays in the last 30 days')}
                </Text>
              </View>
            </View>
          ) : null}

          {stats && stats.topArtists.length > 0 ? (
            <View style={card}>
              <Text style={{ fontFamily: FONT.bold, fontSize: 13, color: theme.fg, textAlign: alignStart }}>
                {t('هنرمندان محبوب ۳۰ روز گذشته', 'Top artists · last 30 days')}
              </Text>
              {stats.topArtists.slice(0, 5).map((artist) => (
                <View key={artist.name} style={{ gap: 4 }}>
                  <View style={{ flexDirection: rowDir, justifyContent: 'space-between', gap: 8 }}>
                    <Text numberOfLines={1} style={{ flex: 1, fontFamily: FONT.semi, fontSize: 11.5, color: theme.fg, textAlign: alignStart }}>
                      {normalizePersian(artist.name)}
                    </Text>
                    <Text style={{ fontFamily: FONT.bold, fontSize: 10.5, color: theme.muted }}>
                      {num(artist.plays)} {t('پخش', 'plays')}
                    </Text>
                  </View>
                  <View style={{ height: 6, borderRadius: 999, backgroundColor: theme.surfaceElevated, overflow: 'hidden' }}>
                    <View
                      style={{
                        width: `${Math.max(6, Math.round((artist.plays / maxArtistPlays) * 100))}%`,
                        height: '100%',
                        backgroundColor: theme.accent,
                        borderRadius: 999,
                      }}
                    />
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          {stats && stats.topTracks.length > 0 ? (
            <View style={card}>
              <Text style={{ fontFamily: FONT.bold, fontSize: 13, color: theme.fg, textAlign: alignStart }}>
                {t('قطعه‌های پرتکرار', 'Most played tracks')}
              </Text>
              {stats.topTracks.slice(0, 5).map((track, index) => (
                <View key={track.id} style={{ flexDirection: rowDir, alignItems: 'center', gap: 8 }}>
                  <Text style={{ fontFamily: FONT.black, fontSize: 11, color: theme.accentText, width: 16 }}>
                    {num(index + 1)}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontFamily: FONT.semi, fontSize: 11.5, color: theme.fg, textAlign: alignStart }}>
                      {normalizePersian(track.title)}
                    </Text>
                    <Text numberOfLines={1} style={{ fontFamily: FONT.regular, fontSize: 10, color: theme.muted, textAlign: alignStart }}>
                      {normalizePersian(track.artistName)}
                    </Text>
                  </View>
                  <Text style={{ fontFamily: FONT.bold, fontSize: 10.5, color: theme.muted }}>
                    {num(track.plays)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {stats && stats.plays === 0 ? (
            <View style={[card, { alignItems: 'center', paddingVertical: 20 }]}>
              <Ionicons name="stats-chart-outline" size={26} color={theme.muted} />
              <Text style={{ fontFamily: FONT.regular, fontSize: 11.5, color: theme.muted, textAlign: 'center', lineHeight: 19 }}>
                {t('هنوز آماری برای ۳۰ روز گذشته نیست؛ چند آهنگ بشنو تا داشبورد پر شود.', 'No stats for the last 30 days yet; listen to a few tracks to fill the dashboard.')}
              </Text>
            </View>
          ) : null}
        </>
      )}
    </PanelScroll>
  );
}

function boundingInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
