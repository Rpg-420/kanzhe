/**
 * Runtime storage registry for the API process.
 *
 * Builds drivers from `MEDIA_*` env (storage/env.ts) lazily and caches them by
 * the config they were built from, so changing env (tests) or Config (bases)
 * produces fresh drivers. The local driver's root is MEDIA_LOCAL_ROOT, defaulting
 * to `<IMPORT_ROOT>/.media-store` — never the import directory itself.
 */
import path from 'node:path';
import { IMPORT_ROOT } from '../lib/media-input';
import { readStorageConfig, type StorageConfig } from './env';
import { createStorageBackends, type StorageBackends } from './index';

export interface StorageRuntime {
  config: StorageConfig;
  backends: StorageBackends;
  localRoot: string;
}

let cachedKey = '';
let cached: StorageRuntime | null = null;

export function resetStorageRuntimeForTests(): void {
  cachedKey = '';
  cached = null;
}

export function storageRuntime(env: NodeJS.ProcessEnv = process.env): StorageRuntime {
  const config = readStorageConfig(env);
  const localRoot = (env.MEDIA_LOCAL_ROOT ?? '').trim() || path.join(IMPORT_ROOT, '.media-store');
  // Backends depend only on parsed config + local root.
  const key = JSON.stringify({ config, localRoot });
  if (cached && cachedKey === key) return cached;
  const backends = createStorageBackends(config, { localRoot, mock: config.mode === 'mock' });
  cached = { config, backends, localRoot };
  cachedKey = key;
  return cached;
}

/** Map a MediaReplica.backend string to a configured driver, if any. */
export function backendDriver(backends: StorageBackends, name: string) {
  switch (name) {
    case 'ftp-hot': return backends.hot;
    case 's3-master': return backends.master;
    case 'arvan': return backends.arvan;
    case 'uploadam': return backends.cold;
    case 'local': return backends.local;
    case 'mock': return backends.mock;
    default: return null;
  }
}
