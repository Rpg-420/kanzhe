/**
 * Presentational offline queue / conflict panel. All persistence and replay
 * decisions live in useOfflineSync; this component only renders and forwards
 * the listener's choices.
 */
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  actionIsDeferred,
  actionIsWaiting,
  actionKind,
  actionSummary,
  type QueuedAction, type ReplayConflict,
} from '../offline-actions';
import { formatAppString, useAppLang } from './i18n';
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
  const { rowDir, alignStart, m, num } = useAppLang();
  const { theme } = useAppTheme();

  const pendingKindLabel = (item: QueuedAction): string => {
    switch (actionKind(item)) {
      case 'like': return m.kindLike;
      case 'unlike': return m.kindUnlike;
      case 'playlist': return m.kindPlaylistLegacy;
      case 'play': return m.kindPlay;
      default: return m.kindOther;
    }
  };
  const pendingStatusLabel = (item: QueuedAction): string => {
    if (actionIsDeferred(item)) return m.statusDeferred;
    return actionIsWaiting(item) ? m.statusWaiting : m.statusReady;
  };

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
        {formatAppString(m.pendingTitleCount, { n: num(pending.length) })}
      </Text>
      {pending.length === 0 ? (
        <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
          {m.allSynced}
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
        <Pressable
          onPress={onReplayDeferred}
          accessibilityRole="button"
          accessibilityLabel={m.replayDeferredA11y}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <Text style={{ color: theme.accent, fontFamily: FONT.semi, fontSize: 12, textAlign: alignStart }}>
            {formatAppString(m.replayDeferredCount, { n: num(deferredCount) })}
          </Text>
        </Pressable>
      ) : null}

      <Text style={[typeStyle(TYPE.bodyStrong), { color: theme.fg, textAlign: alignStart, marginTop: SPACE.xs }]}>
        {formatAppString(m.syncConflictsCount, { n: num(conflicts.length) })}
      </Text>
      {conflicts.length === 0 ? (
        <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
          {m.noConflicts}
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
                    { label: m.conflictRetryNow, onPress: () => onRetryConflict(item.id) },
                    { label: m.conflictServerWins, onPress: () => onServerWins(item.id) },
                    { label: m.conflictLocalWins, onPress: () => onLocalWins(item.id) },
                    { label: m.conflictDismiss, onPress: () => onDismissConflict(item.id) },
                  ].map((btn) => (
                    <Pressable
                      key={btn.label}
                      onPress={btn.onPress}
                      accessibilityRole="button"
                      accessibilityLabel={btn.label}
                      style={{
                        minHeight: 44,
                        minWidth: 44,
                        justifyContent: 'center',
                        alignItems: 'center',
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
        <Pressable
          onPress={onDismissAll}
          accessibilityRole="button"
          accessibilityLabel={m.dismissAllConflicts}
          style={{ alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingTop: 4 }}
        >
          <Text style={{ color: theme.accent, fontFamily: FONT.semi, fontSize: 12 }}>
            {m.dismissAllConflicts}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
