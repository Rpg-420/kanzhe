/**
 * Presentational offline queue / conflict panel. All persistence and replay
 * decisions live in useOfflineSync; this component only renders and forwards
 * the listener's choices. Styled with the prototype storage-card / offline-row.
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
import { FONT } from './ui/tokens';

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
  const { alignStart, m, num } = useAppLang();
  const { theme } = useAppTheme();

  const styles = StyleSheet.create({
    card: {
      marginBottom: 12,
      padding: 14,
      borderRadius: 15,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.card,
      gap: 8,
    },
    bigRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
    bigTitle: { color: theme.fg, fontFamily: FONT.black, fontSize: 15, textAlign: alignStart, flexShrink: 1 },
    bigMeta: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10 },
    empty: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, lineHeight: 17, textAlign: alignStart },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: 12,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
    },
    rowMain: { flex: 1, minWidth: 0 },
    rowTitle: { color: theme.fg, fontFamily: FONT.semi, fontSize: 11.5, textAlign: alignStart },
    rowSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10, marginTop: 1, textAlign: alignStart },
    links: { minHeight: 44, justifyContent: 'center' },
    linkText: { color: theme.accentText, fontFamily: FONT.semi, fontSize: 12, textAlign: alignStart },
    dangerDot: { width: 8, height: 8, borderRadius: 999, backgroundColor: theme.danger },
    conflictWrap: { gap: 6, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card },
    conflictTitle: { color: theme.danger, fontFamily: FONT.semi, fontSize: 11, lineHeight: 17, textAlign: alignStart },
    actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    actionBtn: {
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 12,
      borderRadius: 999,
      backgroundColor: theme.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.border,
    },
    actionText: { color: theme.accentText, fontFamily: FONT.semi, fontSize: 11 },
    dismissBtn: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  });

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
    <View style={styles.card}>
      <View style={styles.bigRow}>
        <Text style={styles.bigTitle}>{formatAppString(m.pendingTitleCount, { n: num(pending.length) })}</Text>
        <Text style={styles.bigMeta}>{m.allSynced}</Text>
      </View>
      {pending.length === 0 ? (
        <Text style={styles.empty}>{m.allSynced}</Text>
      ) : (
        <View style={{ maxHeight: 140 }}>
          <FlatList
            data={pending}
            keyExtractor={queuedActionKey}
            renderItem={({ item }) => (
              <View style={styles.row}>
                <View style={styles.rowMain}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{pendingKindLabel(item)} · {pendingStatusLabel(item)}</Text>
                  <Text style={styles.rowSub} numberOfLines={1}>{actionSummary(item)}</Text>
                </View>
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
          style={styles.links}
        >
          <Text style={styles.linkText}>
            {formatAppString(m.replayDeferredCount, { n: num(deferredCount) })}
          </Text>
        </Pressable>
      ) : null}

      <View style={styles.bigRow}>
        <Text style={styles.bigTitle}>{formatAppString(m.syncConflictsCount, { n: num(conflicts.length) })}</Text>
      </View>
      {conflicts.length === 0 ? (
        <Text style={styles.empty}>{m.noConflicts}</Text>
      ) : (
        <View style={{ maxHeight: 180, gap: 6 }}>
          <FlatList
            data={conflicts}
            keyExtractor={conflictKey}
            renderItem={({ item }) => (
              <View style={styles.conflictWrap}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={styles.dangerDot} />
                  <Text style={styles.conflictTitle} numberOfLines={2}>
                    {actionSummary(item)} · {item.error}
                  </Text>
                </View>
                <View style={styles.actionRow}>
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
                      style={styles.actionBtn}
                    >
                      <Text style={styles.actionText}>{btn.label}</Text>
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
          style={styles.dismissBtn}
        >
          <Text style={styles.linkText}>{m.dismissAllConflicts}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
