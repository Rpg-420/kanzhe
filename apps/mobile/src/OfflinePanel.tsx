/**
 * Presentational offline queue / conflict panel. All persistence and replay
 * decisions live in useOfflineSync; this component only renders and forwards
 * the listener's choices.
 */
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  actionSummary,
  type QueuedAction, type ReplayConflict,
} from '../offline-actions';
import { useAppLang } from './i18n';
import { MOBILE_STRINGS, pendingKindLabel, pendingStatusLabel } from './strings';
import { useAppTheme } from './theme';
import { FONT, RADIUS, SPACE, TYPE, typeStyle } from './ui/tokens';

const queuedActionKey = (item: QueuedAction): string => item.id;
const conflictKey = (item: ReplayConflict): string => item.id;

export interface OfflinePanelProps {
  pending: QueuedAction[];
  conflicts: ReplayConflict[];
  deferredCount: number;
  onReplayDeferred: () => void;
  onRetryConflict: (id: string) => void;
  onServerWins: (id: string) => void;
  onLocalWins: (id: string) => void;
  onDismissConflict: (id: string) => void;
  onDismissAll: () => void;
}

export function OfflinePanel({
  pending, conflicts, deferredCount,
  onReplayDeferred, onRetryConflict, onServerWins, onLocalWins,
  onDismissConflict, onDismissAll,
}: OfflinePanelProps) {
  const { lang, rowDir, alignStart, num } = useAppLang();
  const { theme } = useAppTheme();

  return (
    <View
      style={{
        marginBottom: SPACE.md,
        padding: SPACE.md,
        borderRadius: RADIUS.md,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.border,
        backgroundColor: theme.card,
        gap: SPACE.sm,
      }}
    >
      <Text style={[typeStyle(TYPE.bodyStrong), { color: theme.fg, textAlign: alignStart }]}>
        {lang === 'fa' ? `صف عملیات آفلاین (${num(pending.length)})` : `Pending offline actions (${num(pending.length)})`}
      </Text>
      {pending.length === 0 ? (
        <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
          {lang === 'fa' ? 'همه تغییرات همگام هستند.' : 'All changes are synced.'}
        </Text>
      ) : (
        <View style={{ maxHeight: 140 }}>
          <FlatList
            data={pending}
            keyExtractor={queuedActionKey}
            renderItem={({ item }) => (
              <View style={{ paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border }}>
                <Text style={[typeStyle(TYPE.micro), { color: theme.muted, textAlign: alignStart }]}>
                  {pendingKindLabel(item)} · {actionSummary(item)} · {pendingStatusLabel(item)}
                </Text>
              </View>
            )}
          />
        </View>
      )}
      {deferredCount > 0 ? (
        <Pressable onPress={onReplayDeferred} style={{ paddingVertical: 4 }}>
          <Text style={{ color: theme.accent, fontFamily: FONT.semi, fontSize: 12, textAlign: alignStart }}>
            {lang === 'fa' ? `ارسال مجدد موارد معوق (${num(deferredCount)})` : `Replay deferred (${num(deferredCount)})`}
          </Text>
        </Pressable>
      ) : null}

      <Text style={[typeStyle(TYPE.bodyStrong), { color: theme.fg, textAlign: alignStart, marginTop: SPACE.xs }]}>
        {lang === 'fa' ? `تعارض‌های همگام‌سازی (${num(conflicts.length)})` : `Sync conflicts (${num(conflicts.length)})`}
      </Text>
      {conflicts.length === 0 ? (
        <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
          {lang === 'fa' ? 'تعارضی وجود ندارد.' : 'No conflicts.'}
        </Text>
      ) : (
        <View style={{ maxHeight: 180 }}>
          <FlatList
            data={conflicts}
            keyExtractor={conflictKey}
            renderItem={({ item }) => (
              <View style={{ paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border, gap: 6 }}>
                <Text style={[typeStyle(TYPE.micro), { color: theme.danger, textAlign: alignStart }]}>
                  {actionSummary(item)} · {item.error}
                </Text>
                <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 8 }}>
                  {[
                    { label: MOBILE_STRINGS.retryNow, onPress: () => onRetryConflict(item.id) },
                    { label: MOBILE_STRINGS.serverWins, onPress: () => onServerWins(item.id) },
                    { label: MOBILE_STRINGS.localWins, onPress: () => onLocalWins(item.id) },
                    { label: MOBILE_STRINGS.dismissConflict, onPress: () => onDismissConflict(item.id) },
                  ].map((btn) => (
                    <Pressable
                      key={btn.label}
                      onPress={btn.onPress}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: RADIUS.xs,
                        backgroundColor: theme.surfaceElevated,
                        borderWidth: StyleSheet.hairlineWidth,
                        borderColor: theme.border,
                      }}
                    >
                      <Text style={{ color: theme.accent, fontFamily: FONT.semi, fontSize: 11 }}>{btn.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
          />
        </View>
      )}
      {conflicts.length > 0 ? (
        <Pressable onPress={onDismissAll} style={{ alignItems: 'center', paddingTop: 4 }}>
          <Text style={{ color: theme.accent, fontFamily: FONT.semi, fontSize: 12 }}>
            {lang === 'fa' ? 'پاک کردن همه تعارض‌ها' : 'Dismiss all conflicts'}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
