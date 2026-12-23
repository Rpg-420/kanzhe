/**
 * Storage backend registry: turns a validated StorageConfig (storage/env.ts)
 * into concrete drivers and keeps them lazily constructed so a process that
 * never touches storage never opens an FTP connection or an S3 client.
 */
import type { StorageConfig } from './env';
import { createFtpHotBackend } from './ftp-hot';
import { createLocalBackend } from './local';
import { createMockBackend, type MockBackend } from './mock';
import { createS3Backend } from './s3';
import { createUploadamBackend } from './uploadam';
import type { StorageBackend } from './types';

export interface StorageBackends {
  hot: StorageBackend | null;
  master: StorageBackend | null;
  arvan: StorageBackend | null;
  cold: StorageBackend | null;
  local: StorageBackend;
  /** In tests / MEDIA_STORAGE_MODE=mock. */
  mock: MockBackend | null;
}

export function createStorageBackends(config: StorageConfig, opts: { localRoot: string; mock?: boolean }): StorageBackends {
  const hot = config.hot
    ? createFtpHotBackend({
        host: config.hot.host,
        port: config.hot.port,
        user: config.hot.user,
        password: config.hot.password,
        root: config.hot.root,
        tls: config.hot.tls,
        allowSelfSigned: config.hot.allowSelfSigned,
        publicBase: config.hot.publicBase,
        concurrency: config.hot.concurrency,
      })
    : null;
  const master = config.master
    ? createS3Backend({
        name: 's3-master',
        endpoint: config.master.endpoint,
        region: config.master.region,
        bucket: config.master.bucket,
        accessKeyId: config.master.accessKeyId,
        secretAccessKey: config.master.secretAccessKey,
        forcePathStyle: config.master.forcePathStyle,
      })
    : null;
  const arvan = config.arvan
    ? createS3Backend({
        name: 'arvan',
        endpoint: config.arvan.endpoint,
        region: config.arvan.region,
        bucket: config.arvan.bucket,
        accessKeyId: config.arvan.accessKeyId,
        secretAccessKey: config.arvan.secretAccessKey,
        forcePathStyle: config.arvan.forcePathStyle,
      })
    : null;
  const cold = config.cold && config.cold.tokens.length > 0
    ? createUploadamBackend({ endpoint: config.cold.endpoint, token: config.cold.tokens[0] })
    : null;
  const mock = opts.mock || config.mode === 'mock' ? createMockBackend() : null;
  return {
    hot,
    master,
    arvan,
    cold,
    local: createLocalBackend({ root: opts.localRoot }),
    mock,
  };
}
