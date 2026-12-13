/**
 * In-app update banner. Purely presentational: the update hook owns discovery,
 * download progress and install, this component only renders the banner and
 * forwards the two user intents (install now / dismiss).
 */
import { Pressable, Text, View } from 'react-native';
import { FONT } from '../../ui/tokens';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../theme';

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
  return (
    <View style={{ backgroundColor: theme.surfaceElevated, borderBottomWidth: 1, borderBottomColor: `${theme.accent}55`, paddingHorizontal: 14, paddingVertical: 10, paddingTop: 38, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.fg, fontSize: 13, fontFamily: FONT.bold }} numberOfLines={1}>
            نسخه جدید {versionName} آماده نصب است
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
          style={{ backgroundColor: theme.accent, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, opacity: busy ? 0.75 : 1 }}
        >
          <Text style={{ color: theme.onAccent, fontSize: 12, fontFamily: FONT.bold }}>
            {busy ? `${progress ?? 0}%` : 'دانلود و نصب'}
          </Text>
        </Pressable>
        {!busy && (
          <Pressable onPress={onDismiss} hitSlop={8}>
            <Ionicons name="close" size={18} color={theme.muted} />
          </Pressable>
        )}
      </View>
      {busy && progress !== null ? (
        <View style={{ height: 4, borderRadius: 999, backgroundColor: theme.border, overflow: 'hidden' }}>
          <View style={{ height: '100%', width: `${progress}%`, backgroundColor: theme.accent }} />
        </View>
      ) : null}
      {error ? (
        <Text style={{ color: theme.danger, fontSize: 11 }}>{error}</Text>
      ) : null}
    </View>
  );
}
