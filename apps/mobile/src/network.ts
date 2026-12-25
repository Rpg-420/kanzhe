/**
 * The device's current data transport, mirrored from the native layer.
 *
 * Streaming bitrate follows the network: Wi-Fi and mobile data each have their
 * own quality setting, so playback has to know which one it is on *before* it
 * builds the stream URL — the request carries `?quality=` and the server picks
 * the matching `TrackVariant`. The native `KanzheMedia` module reports the active
 * transport at startup and re-emits on every change (Wi-Fi <-> mobile handover),
 * and this store keeps the latest value for the synchronous callers in
 * `usePlayback`.
 */
import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

export type ConnectionType = 'wifi' | 'cellular' | 'ethernet' | 'other' | 'none';

type KanzheMediaNet = { getConnectionType?: () => Promise<string> };

const CONNECTION_TYPES: readonly ConnectionType[] = ['wifi', 'cellular', 'ethernet', 'other', 'none'];

let cached: ConnectionType = 'other';
let listenerAttached = false;

function normalize(raw: unknown): ConnectionType {
  return CONNECTION_TYPES.includes(raw as ConnectionType) ? (raw as ConnectionType) : 'other';
}

/** Latest known transport. Synchronous by design: URL building cannot await. */
export function getConnectionType(): ConnectionType {
  return cached;
}

/** True on mobile data — the network whose quality setting is the metered one. */
export function isCellularConnection(): boolean {
  return cached === 'cellular';
}

export function applyConnectionType(raw: unknown): ConnectionType {
  cached = normalize(raw);
  return cached;
}

/**
 * Attaches the native listener and reads the opening value. Safe to call from
 * several mount points: the listener is attached once, later calls only refresh
 * the cached value.
 */
export async function initNetworkType(): Promise<ConnectionType> {
  if (!listenerAttached) {
    listenerAttached = true;
    DeviceEventEmitter.addListener('kanzheConnection', (info?: { type?: string }) => {
      applyConnectionType(info?.type);
    });
  }
  if (Platform.OS === 'android') {
    const jm = (NativeModules as { KanzheMedia?: KanzheMediaNet }).KanzheMedia;
    try {
      const raw = await jm?.getConnectionType?.();
      if (raw) applyConnectionType(raw);
    } catch { /* keep whatever the listener already told us */ }
  }
  return cached;
}
