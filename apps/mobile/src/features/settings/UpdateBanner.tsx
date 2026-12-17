/**
 * In-app update banner. Purely presentational: the update hook owns discovery,
 * download progress and install, this component only renders the banner and
 * forwards the two user intents (install now / dismiss).
 */
import { Pressable, Text, View } from 'react-native';
import { FONT } from '../../ui/tokens';
import { Ionicons } from '@expo/vector-icons';
import { useAppLang } from '../../i18n';
import { toPersianDigits } from '../../persian';
import { useAppTheme } from '../../theme';

export interface UpdateBannerProps {
  versionName: string;
  releaseNotes?: string;
  busy: boolean;
  progress: number | null;
  error: string;
  onInstall: () => void;
  onDismiss: () => void;
}

export function UpdateBanner({
  versionName,
  releaseNotes,
  busy,
  progress,
  error,
  onInstall,
  onDismiss,
}: UpdateBannerProps) {
  const { theme } = useAppTheme();
  const { lang } = useAppLang();
  const percent = `${toPersianDigits(Math.max(0, Math.min(100, Math.round(progress ?? 0))))}٪`;
  return (
    <View style={{ backgroundColor: theme.surfaceElevated, borderBottomWidth: 1, borderBottomColor: `${theme.accent}55`, paddingHorizontal: 14, paddingVertical: 10, paddingTop: 38, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.fg, fontSize: 13, fontFamily: FONT.bold }} numberOfLines={1}>
            {lang === 'fa' ? `نسخه جدید ${versionName} آماده نصب است` : `New version ${versionName} is ready`}
          </Text>
          {releaseNotes ? (
            <Text style={{ color: theme.muted, fontSize: 11, marginTop: 2 }} numberOfLines={2}>
              {releaseNotes}
            </Text>
          ) : null}
        </View>
        <Pressable
          disabled={busy}
          onPress={onInstall}
          accessibilityRole="button"
          accessibilityLabel={lang === 'fa' ? 'دانلود و نصب نسخه جدید' : 'Download and install update'}
          accessibilityState={{ disabled: busy }}
          style={{ minHeight: 44, justifyContent: 'center', backgroundColor: theme.accent, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, opacity: busy ? 0.75 : 1 }}
        >
          <Text style={{ color: theme.onAccent, fontSize: 12, fontFamily: FONT.bold }}>
            {busy ? percent : (lang === 'fa' ? 'دانلود و نصب' : 'Install')}
          </Text>
        </Pressable>
        {!busy && (
          <Pressable
            onPress={onDismiss}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={lang === 'fa' ? 'بستن' : 'Dismiss'}
            style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="close" size={18} color={theme.muted} />
          </Pressable>
        )}
      </View>
      {busy && progress !== null ? (
        <View style={{ height: 4, borderRadius: 999, backgroundColor: theme.border, overflow: 'hidden' }}>
          <View style={{ height: '100%', width: `${Math.max(0, Math.min(100, progress))}%`, backgroundColor: theme.accent }} />
        </View>
      ) : null}
      {error ? (
        <Text style={{ color: theme.danger, fontSize: 11 }}>{error}</Text>
      ) : null}
    </View>
  );
}
