/**
 * Central storage configuration: the single place that reads the `MEDIA_*`
 * variables. Values are validated here and never echoed back in error messages
 * (secrets stay out of logs and doctor output).
 *
 * Defaults are deliberately off: `MEDIA_STORAGE_MODE=local`, `MEDIA_HOT_ENABLED`
 * unset, runtime `mediaRouting.preferHot` off — a deploy without the new env
 * behaves exactly as before.
 */
export type StorageMode = 'local' | 'hot' | 'mock';

/**
 * Every MEDIA_* variable the storage layer reads. Kept as data so a test can
 * prove each one is documented in .env.example (the env-parity guard detects
 * `process.env.NAME`, while this module reads names dynamically).
 */
export const STORAGE_ENV_NAMES = [
  'MEDIA_STORAGE_MODE',
  'MEDIA_HOT_ENABLED',
  'MEDIA_LOCAL_ROOT',
  'MEDIA_HOT_FTP_HOST',
  'MEDIA_HOT_FTP_PORT',
  'MEDIA_HOT_FTP_USER',
  'MEDIA_HOT_FTP_PASS',
  'MEDIA_HOT_FTP_ROOT',
  'MEDIA_HOT_FTP_TLS',
  'MEDIA_HOT_FTP_ALLOW_SELF_SIGNED',
  'MEDIA_HOT_FTP_CONCURRENCY',
  'MEDIA_HOT_PUBLIC_BASE',
  'MEDIA_HOT_DIRECT_BASE',
  'MEDIA_COVER_PUBLIC_BASE',
  'MEDIA_MASTER_S3_ENDPOINT',
  'MEDIA_MASTER_S3_REGION',
  'MEDIA_MASTER_S3_BUCKET',
  'MEDIA_MASTER_S3_ACCESS_KEY',
  'MEDIA_MASTER_S3_SECRET_KEY',
  'MEDIA_MASTER_S3_FORCE_PATH_STYLE',
  'MEDIA_ARVAN_S3_ENDPOINT',
  'MEDIA_ARVAN_S3_REGION',
  'MEDIA_ARVAN_S3_BUCKET',
  'MEDIA_ARVAN_S3_ACCESS_KEY',
  'MEDIA_ARVAN_S3_SECRET_KEY',
  'MEDIA_ARVAN_S3_FORCE_PATH_STYLE',
  'MEDIA_COLD_UPLOADAM_ENDPOINT',
  'MEDIA_COLD_UPLOADAM_TOKEN_ACC1',
  'MEDIA_COLD_UPLOADAM_TOKEN_ACC2',
  'MEDIA_COLD_UPLOADAM_TOKEN_ACC3',
  'MEDIA_UPLOAD_CONCURRENCY',
  'MEDIA_VERIFY_SAMPLE_PCT',
  'MEDIA_BANDWIDTH_METER',
] as const;

export interface HotConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  /** Remote directory that holds the namespace (validated with PWD/LIST). */
  root: string;
  tls: boolean;
  allowSelfSigned: boolean;
  concurrency: number;
  publicBase: string;
  /** Direct host base used for long-tail tracks when it differs from publicBase. */
  directBase: string | null;
  coverBase: string | null;
}

export interface S3BackendConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface ColdConfig {
  endpoint: string;
  tokens: string[];
}

export interface StorageConfig {
  mode: StorageMode;
  hotEnabled: boolean;
  hotConfigured: boolean;
  hot: HotConfig | null;
  master: S3BackendConfig | null;
  arvan: S3BackendConfig | null;
  cold: ColdConfig | null;
  uploadConcurrency: number;
  verifySamplePct: number;
  bandwidthMeter: boolean;
  errors: string[];
}

function str(env: NodeJS.ProcessEnv, name: string): string {
  return (env[name] ?? '').trim();
}

function bool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = str(env, name).toLowerCase();
  if (raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function intInRange(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number, errors: string[]): number {
  const raw = str(env, name);
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    errors.push(`${name} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  return value;
}

function httpUrl(name: string, value: string, errors: string[]): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      errors.push(`${name} must be an http(s) URL`);
      return null;
    }
    return value.replace(/\/+$/, '');
  } catch {
    errors.push(`${name} is not a valid URL`);
    return null;
  }
}

function s3Config(env: NodeJS.ProcessEnv, prefix: string, errors: string[]): S3BackendConfig | null {
  const names = {
    endpoint: `${prefix}_ENDPOINT`,
    region: `${prefix}_REGION`,
    bucket: `${prefix}_BUCKET`,
    access: `${prefix}_ACCESS_KEY`,
    secret: `${prefix}_SECRET_KEY`,
    pathStyle: `${prefix}_FORCE_PATH_STYLE`,
  };
  const values = {
    endpoint: str(env, names.endpoint),
    region: str(env, names.region),
    bucket: str(env, names.bucket),
    access: str(env, names.access),
    secret: str(env, names.secret),
  };
  const anySet = Object.values(values).some((v) => v !== '') || str(env, names.pathStyle) !== '';
  if (!anySet) return null;
  const endpoint = httpUrl(names.endpoint, values.endpoint, errors);
  const missing: string[] = [];
  if (!endpoint) missing.push(names.endpoint);
  if (!values.bucket) missing.push(names.bucket);
  if (!values.access) missing.push(names.access);
  if (!values.secret) missing.push(names.secret);
  for (const name of missing) {
    if (!errors.some((e) => e.startsWith(name))) errors.push(`${name} is required when ${prefix} is configured`);
  }
  if (!endpoint || !values.bucket || !values.access || !values.secret) return null;
  return {
    endpoint,
    region: values.region || 'us-east-1',
    bucket: values.bucket,
    accessKeyId: values.access,
    secretAccessKey: values.secret,
    forcePathStyle: bool(env, names.pathStyle, true),
  };
}

/** Parse and validate the storage environment. Pure over `env`. */
export function readStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const errors: string[] = [];
  const rawMode = str(env, 'MEDIA_STORAGE_MODE').toLowerCase() || 'local';
  let mode: StorageMode = 'local';
  if (rawMode === 'local' || rawMode === 'hot' || rawMode === 'mock') mode = rawMode;
  else errors.push('MEDIA_STORAGE_MODE must be "local", "hot" or "mock"');

  const hotEnabled = bool(env, 'MEDIA_HOT_ENABLED', false) || mode === 'hot';
  let hot: HotConfig | null = null;
  const hotNames = {
    host: 'MEDIA_HOT_FTP_HOST', port: 'MEDIA_HOT_FTP_PORT', user: 'MEDIA_HOT_FTP_USER',
    pass: 'MEDIA_HOT_FTP_PASS', root: 'MEDIA_HOT_FTP_ROOT', tls: 'MEDIA_HOT_FTP_TLS',
    concurrency: 'MEDIA_HOT_FTP_CONCURRENCY', publicBase: 'MEDIA_HOT_PUBLIC_BASE',
    directBase: 'MEDIA_HOT_DIRECT_BASE', coverBase: 'MEDIA_COVER_PUBLIC_BASE',
    allowSelfSigned: 'MEDIA_HOT_FTP_ALLOW_SELF_SIGNED',
  };
  if (hotEnabled) {
    const host = str(env, hotNames.host);
    const user = str(env, hotNames.user);
    const password = str(env, hotNames.pass);
    const publicBase = httpUrl(hotNames.publicBase, str(env, hotNames.publicBase), errors);
    const missing: string[] = [];
    if (!host) missing.push(hotNames.host);
    if (!user) missing.push(hotNames.user);
    if (!password) missing.push(hotNames.pass);
    if (!str(env, hotNames.publicBase)) missing.push(hotNames.publicBase);
    for (const name of missing) errors.push(`${name} is required when Hot storage is enabled`);
    // Port/concurrency are validated even when another required field is missing,
    // so one run of storage:doctor reports every bad value at once.
    const hotPort = intInRange(env, hotNames.port, 21, 1, 65535, errors);
    const hotConcurrency = intInRange(env, hotNames.concurrency, 1, 1, 2, errors);
    if (host && user && password && publicBase) {
      hot = {
        host,
        port: hotPort,
        user,
        password,
        root: str(env, hotNames.root) || '/',
        tls: bool(env, hotNames.tls, true),
        allowSelfSigned: bool(env, hotNames.allowSelfSigned, false),
        concurrency: hotConcurrency,
        publicBase,
        directBase: httpUrl(hotNames.directBase, str(env, hotNames.directBase), errors),
        coverBase: httpUrl(hotNames.coverBase, str(env, hotNames.coverBase), errors),
      };
    }
  }

  const master = s3Config(env, 'MEDIA_MASTER_S3', errors);
  const arvan = s3Config(env, 'MEDIA_ARVAN_S3', errors);

  const tokens = ['MEDIA_COLD_UPLOADAM_TOKEN_ACC1', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC2', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC3']
    .map((name) => str(env, name))
    .filter((t) => t !== '');
  let cold: ColdConfig | null = null;
  if (tokens.length > 0 || str(env, 'MEDIA_COLD_UPLOADAM_ENDPOINT')) {
    const endpoint = httpUrl('MEDIA_COLD_UPLOADAM_ENDPOINT', str(env, 'MEDIA_COLD_UPLOADAM_ENDPOINT') || 'https://upload.am', errors);
    if (endpoint && tokens.length > 0) cold = { endpoint, tokens };
  }

  return {
    mode,
    hotEnabled,
    hotConfigured: hot !== null,
    hot,
    master,
    arvan,
    cold,
    uploadConcurrency: intInRange(env, 'MEDIA_UPLOAD_CONCURRENCY', 2, 1, 8, errors),
    verifySamplePct: intInRange(env, 'MEDIA_VERIFY_SAMPLE_PCT', 5, 0, 100, errors),
    bandwidthMeter: bool(env, 'MEDIA_BANDWIDTH_METER', false),
    errors,
  };
}
