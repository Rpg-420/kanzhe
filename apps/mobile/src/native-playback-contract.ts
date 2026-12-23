export interface QueueRow { id: string; streamUrl: string; duration: number; title?: string; artistName?: string; coverUrl?: string | null }
export interface NativeQueueItem { id: string; uri: string; title: string; artist: string; artwork: string | null }
export interface NativeQueue {
  items: NativeQueueItem[];
  index: number;
  repeat: 'off' | 'all' | 'one';
  shuffle: boolean;
  stopAfterTrack: boolean;
}

/** Credentials belong to the API origin, not its CDN or a catalogue URL. */
export function scopedPlaybackHeaders(uri: string, apiBase: string, headers: Record<string, string>): Record<string, string> {
  try {
    const target = new URL(uri);
    const api = new URL(apiBase);
    return /^https?:$/.test(target.protocol) && !target.username && !target.password && target.origin === api.origin
      ? { ...headers } : {};
  } catch { return {}; }
}

export function buildNativeQueue(
  state: { queue: readonly QueueRow[]; index: number; repeat: NativeQueue['repeat']; shuffle: boolean },
  options: { resolve: (row: QueueRow) => string; pins: readonly { id: string; uri: string }[]; offlineOnly: boolean; stopAfterTrack: boolean; artwork?: (url: string) => string },
): NativeQueue {
  const selectedId = state.queue[state.index]?.id;
  const pins = new Map(options.pins.map((pin) => [pin.id, pin.uri]));
  const items = state.queue.flatMap((row): NativeQueueItem[] => {
    const local = pins.get(row.id) ?? (/^(file|content):\/\//.test(row.streamUrl) ? row.streamUrl : null);
    if (options.offlineOnly && !local) return [];
    return [{ id: row.id, uri: local ?? options.resolve(row), title: row.title ?? '', artist: row.artistName ?? '',
      artwork: row.coverUrl ? (options.artwork?.(row.coverUrl) ?? row.coverUrl) : null }];
  });
  return { items, index: items.findIndex((row) => row.id === selectedId), repeat: state.repeat,
    shuffle: state.shuffle, stopAfterTrack: options.stopAfterTrack };
}

/** A stale poll must not replace an on-screen selection whose load is pending. */
export function reconcileNativeTrack(nativeId: string | null, loadedId: string, selectedId: string | null, ids: readonly string[]): number {
  if (!nativeId || nativeId === selectedId || selectedId !== loadedId) return -1;
  return ids.indexOf(nativeId);
}
