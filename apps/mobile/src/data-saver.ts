/**
 * Data Saver preference for mobile streaming (128 kbps vs 320 kbps),
 * persisted in SecureStore.
 */
import * as SecureStore from 'expo-secure-store';

const KEY = 'jm_data_saver';
let cached = false;

export async function loadDataSaver(): Promise<boolean> {
  try {
    const val = await SecureStore.getItemAsync(KEY);
    cached = val === '1';
  } catch { /* ignore */ }
  return cached;
}

export function isDataSaverEnabled(): boolean {
  return cached;
}

export async function setDataSaverEnabled(enabled: boolean): Promise<void> {
  cached = enabled;
  try {
    await SecureStore.setItemAsync(KEY, enabled ? '1' : '0');
  } catch { /* ignore */ }
}
