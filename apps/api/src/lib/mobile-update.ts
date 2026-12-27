/**
 * Mobile release metadata and update policy — pure parsing and validation.
 *
 * The admin form posts raw JSON; the stored row is a JSON blob that may predate
 * the policy fields (channel, forceUpdate, updateMessage). Reading and writing
 * both go through these helpers so an old row still opens in the panel with
 * safe defaults, and a bad write is rejected before it reaches the table.
 */

export type MobileUpdateChannel = 'stable' | 'beta';

export const MOBILE_UPDATE_CHANNELS: readonly MobileUpdateChannel[] = ['stable', 'beta'];
export const DEFAULT_MOBILE_DOWNLOAD_URL = 'https://kanzhe.ir/downloads/kanzhe-mobile.apk';

export const MAX_VERSION_NAME = 40;
export const MAX_RELEASE_NOTES = 400;
export const MAX_UPDATE_MESSAGE = 200;
export const MAX_DOWNLOAD_URL = 500;

export interface MobileAppConfig {
  versionCode: number;
  versionName: string;
  minSupportedVersionCode?: number;
  downloadUrl: string;
  releaseNotes: string;
  /** Release channel: stable for everyone, beta for trial builds. */
  channel?: MobileUpdateChannel;
  /** When true, every client below versionCode must update. */
  forceUpdate?: boolean;
  /** Optional custom copy for the in-app update prompt. */
  updateMessage?: string;
}

export type MobileAppValidation =
  | { ok: true; value: Required<MobileAppConfig> }
  | { ok: false; error: string };

function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function parseMobileChannel(value: unknown): MobileUpdateChannel {
  return value === 'beta' ? 'beta' : 'stable';
}

/**
 * Normalise a stored row. Returns null when the row is not a usable release
 * (missing versionCode/versionName), matching the old reader's behaviour.
 * minSupportedVersionCode is clamped to versionCode: a stored minimum above
 * the latest release would force every client into an update loop.
 */
export function parseMobileAppConfig(raw: unknown): Required<MobileAppConfig> | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Record<string, unknown>;
  const versionCode = Number(parsed.versionCode);
  const versionName = typeof parsed.versionName === 'string' ? parsed.versionName.trim().slice(0, MAX_VERSION_NAME) : '';
  if (!Number.isInteger(versionCode) || versionCode < 1 || !versionName) return null;
  const minRaw = Number(parsed.minSupportedVersionCode ?? 1);
  const minSupportedVersionCode = Number.isInteger(minRaw) && minRaw >= 1
    ? Math.min(minRaw, versionCode)
    : 1;
  const downloadUrl = typeof parsed.downloadUrl === 'string' && parsed.downloadUrl.trim()
    ? parsed.downloadUrl.trim().slice(0, MAX_DOWNLOAD_URL)
    : DEFAULT_MOBILE_DOWNLOAD_URL;
  return {
    versionCode,
    versionName,
    minSupportedVersionCode,
    downloadUrl,
    releaseNotes: cleanString(parsed.releaseNotes, MAX_RELEASE_NOTES),
    channel: parseMobileChannel(parsed.channel),
    forceUpdate: parsed.forceUpdate === true,
    updateMessage: cleanString(parsed.updateMessage, MAX_UPDATE_MESSAGE),
  };
}

/** Validate the PATCH body from /api/v1/admin/config/mobile-app. */
export function validateMobileAppInput(body: unknown): MobileAppValidation {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = Number(input.versionCode);
  if (!Number.isInteger(code) || code < 1 || code > 100000) {
    return { ok: false, error: 'versionCode باید عدد صحیح معتبر باشد.' };
  }
  const minRaw = Number(input.minSupportedVersionCode ?? 1);
  if (!Number.isInteger(minRaw) || minRaw < 1 || minRaw > code) {
    return { ok: false, error: 'minSupportedVersionCode باید عدد صحیح بین ۱ و versionCode باشد.' };
  }
  const versionName = cleanString(input.versionName, MAX_VERSION_NAME);
  if (!versionName) return { ok: false, error: 'versionName الزامی است.' };
  const urlRaw = typeof input.downloadUrl === 'string' ? input.downloadUrl.trim() : '';
  let parsedUrl: URL | null = null;
  try { parsedUrl = new URL(urlRaw); } catch { parsedUrl = null; }
  if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol) || urlRaw.length > MAX_DOWNLOAD_URL) {
    return { ok: false, error: 'downloadUrl باید یک نشانی کامل http یا https باشد.' };
  }
  let channel: MobileUpdateChannel = 'stable';
  if (input.channel !== undefined && input.channel !== null && input.channel !== '') {
    if (input.channel !== 'stable' && input.channel !== 'beta') {
      return { ok: false, error: 'کانال انتشار باید stable یا beta باشد.' };
    }
    channel = input.channel;
  }
  if (input.forceUpdate !== undefined && typeof input.forceUpdate !== 'boolean') {
    return { ok: false, error: 'forceUpdate باید true یا false باشد.' };
  }
  if (input.updateMessage !== undefined && typeof input.updateMessage !== 'string') {
    return { ok: false, error: 'پیام آپدیت باید رشته باشد.' };
  }
  return {
    ok: true,
    value: {
      versionCode: code,
      versionName,
      minSupportedVersionCode: minRaw,
      downloadUrl: urlRaw,
      releaseNotes: cleanString(input.releaseNotes, MAX_RELEASE_NOTES),
      channel,
      forceUpdate: input.forceUpdate === true,
      updateMessage: cleanString(input.updateMessage, MAX_UPDATE_MESSAGE),
    },
  };
}

/**
 * The public policy block embedded in /api/v1/app/version and /api/v1/app/release.
 * The client decides the prompt: below minSupportedVersionCode or with
 * forceUpdate on => mandatory; below versionCode otherwise => optional.
 */
export function publicUpdatePolicy(cfg: MobileAppConfig | null): {
  channel: MobileUpdateChannel;
  forceUpdate: boolean;
  updateMessage: string;
  minSupportedVersionCode: number;
} {
  return {
    channel: parseMobileChannel(cfg?.channel),
    forceUpdate: cfg?.forceUpdate === true,
    updateMessage: cleanString(cfg?.updateMessage, MAX_UPDATE_MESSAGE),
    minSupportedVersionCode: cfg?.minSupportedVersionCode ?? 1,
  };
}
