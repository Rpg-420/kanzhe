/**
 * Presentational offline queue / conflict panel. All persistence and replay
 * decisions live in useOfflineSync; this component only renders and forwards
 * the listener's choices.
 */
import { FlatList, Pressable, Text, View } from 'react-native';
import { faNum } from '@jamiomusic/core';
import {
  actionSummary,
  type QueuedAction, type ReplayConflict,
} from '../offline-actions';
import { MOBILE_STRINGS, pendingKindLabel, pendingStatusLabel } from './strings';
import { s } from './styles';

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
  return (
    <View style={s.offlinePanel}>
      <Text style={s.panelTitle}>
        {MOBILE_STRINGS.pendingTitle} ({faNum(pending.length)})
      </Text>
      {pending.length === 0 ? (
        <Text style={s.artist}>{MOBILE_STRINGS.pendingEmpty}</Text>
      ) : (
        <View style={{ maxHeight: 140 }}>
          <FlatList
            data={pending}
            keyExtractor={queuedActionKey}
            renderItem={({ item }) => (
              <View style={s.offlineRow}>
                <Text style={s.offlineRowText}>
                  {pendingKindLabel(item)} · {actionSummary(item)} · {pendingStatusLabel(item)}
                </Text>
              </View>
            )}
          />
        </View>
      )}
      {deferredCount > 0 ? (
        <Pressable
          accessibilityLabel={MOBILE_STRINGS.replayDeferred}
          onPress={onReplayDeferred}
        >
          <Text style={s.linkSmall}>
            {MOBILE_STRINGS.replayDeferred} ({faNum(deferredCount)})
          </Text>
        </Pressable>
      ) : null}
      <Text style={[s.panelTitle, { marginTop: 10 }]}>
        {MOBILE_STRINGS.conflictsTitle} ({faNum(conflicts.length)})
      </Text>
      {conflicts.length === 0 ? (
        <Text style={s.artist}>{MOBILE_STRINGS.conflictsEmpty}</Text>
      ) : (
        <View style={{ maxHeight: 180 }}>
          <FlatList
            data={conflicts}
            keyExtractor={conflictKey}
            renderItem={({ item }) => (
              <View style={s.conflictRow}>
                <Text style={s.offlineConflictText}>
                  {actionSummary(item)} · {MOBILE_STRINGS.conflictError}: {item.error}
                </Text>
                <View style={s.conflictBtns}>
                  <Pressable
                    accessibilityLabel={MOBILE_STRINGS.retryNow}
                    onPress={() => onRetryConflict(item.id)}
                    style={s.conflictBtn}
                  >
                    <Text style={s.linkTiny}>{MOBILE_STRINGS.retryNow}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityLabel={MOBILE_STRINGS.serverWins}
                    onPress={() => onServerWins(item.id)}
                    style={s.conflictBtn}
                  >
                    <Text style={s.linkTiny}>{MOBILE_STRINGS.serverWins}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityLabel={MOBILE_STRINGS.localWins}
                    onPress={() => onLocalWins(item.id)}
                    style={s.conflictBtn}
                  >
                    <Text style={s.linkTiny}>{MOBILE_STRINGS.localWins}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityLabel={MOBILE_STRINGS.dismissConflict}
                    onPress={() => onDismissConflict(item.id)}
                    style={s.conflictBtn}
                  >
                    <Text style={s.linkTiny}>{MOBILE_STRINGS.dismissConflict}</Text>
                  </Pressable>
                </View>
              </View>
            )}
          />
        </View>
      )}
      {conflicts.length > 0 ? (
        <Pressable onPress={onDismissAll}>
          <Text style={s.link}>{MOBILE_STRINGS.dismissAllConflicts}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
