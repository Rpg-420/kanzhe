/**
 * SMS delivery through IPPanel's Edge API (https://edge.ippanel.com/v1).
 *
 * The account sends one approved pattern (`%code%` variable) to a single
 * recipient — that is the OTP shape: no bulk, no free text, so the operator
 * never holds a message for review and the cost is known per send.
 *
 * Everything here is driven by the deployment environment (never the repo):
 *   IPPANEL_API_KEY       access key from the panel (Developers › Access Keys)
 *   IPPANEL_PATTERN_CODE  approved pattern whose variable is `code`
 *   IPPANEL_FROM_NUMBER   one of the account's sending lines, E.164
 *   IPPANEL_BASE_URL      optional; defaults to the public Edge endpoint
 *
 * With any of the first three missing, `smsConfigured()` is false and the
 * phone-OTP routes answer 503 instead of pretending to send.
 */

export const DEFAULT_IPPANEL_BASE_URL = 'https://edge.ippanel.com/v1';
/** Pattern variable name configured on the IPPanel panel (`%code%`). */
export const IPPANEL_CODE_VARIABLE = 'code';
/** Edge API requests must not hang a login request for a minute. */
export const IPPANEL_TIMEOUT_MS = 15_000;

export interface IppanelSettings {
  apiKey: string;
  patternCode: string;
  fromNumber: string;
  baseUrl: string;
}

export function ippanelSettings(env: NodeJS.ProcessEnv = process.env): IppanelSettings {
  return {
    apiKey: (env.IPPANEL_API_KEY ?? '').trim(),
    patternCode: (env.IPPANEL_PATTERN_CODE ?? '').trim(),
    fromNumber: (env.IPPANEL_FROM_NUMBER ?? '').trim(),
    baseUrl: ((env.IPPANEL_BASE_URL ?? '').trim() || DEFAULT_IPPANEL_BASE_URL).replace(/\/+$/, ''),
  };
}

/** True when every value a send needs is present. */
export function smsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const s = ippanelSettings(env);
  return Boolean(s.apiKey && s.patternCode && s.fromNumber);
}

/**
 * Bulk (free-text) sends use the `webservice` type and need only the access
 * key and an approved sending line — no pattern code.
 */
export function smsBulkConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const s = ippanelSettings(env);
  return Boolean(s.apiKey && s.fromNumber);
}

/** ASCII digits from a user-typed value; Persian and Arabic-Indic digits count. */
export function digitsOnly(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^0-9]/g, '');
}

/**
 * Normalize an Iranian mobile number to `+989xxxxxxxxx`, or null.
 *
 * Accepted shapes: 09xxxxxxxxx, 9xxxxxxxxx, 00989xxxxxxxxx, 989xxxxxxxxx and
 * the same with + prefix, spaces, dashes or Persian digits.
 */
export function normalizeIranPhone(raw: unknown): string | null {
  let digits = digitsOnly(raw);
  if (digits.startsWith('0098')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length === 11) digits = `98${digits.slice(1)}`;
  else if (digits.length === 10 && digits.startsWith('9')) digits = `98${digits}`;
  if (!/^989\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

export interface SmsSendResult {
  ok: boolean;
  /** IPPanel outbox id when the message was accepted for delivery. */
  outboxId?: string;
  /** Operator/API reason when it was refused. */
  error?: string;
}

type FetchLike = typeof fetch;

/**
 * Send the OTP pattern to one recipient. Never throws: network, timeout and
 * API refusals all come back as `{ ok: false, error }` so the caller decides
 * what the user sees and what gets audited.
 */
export async function sendOtpSms(
  phone: string,
  code: string,
  settings: IppanelSettings = ippanelSettings(),
  fetchImpl: FetchLike = fetch,
): Promise<SmsSendResult> {
  const recipient = normalizeIranPhone(phone);
  if (!recipient) return { ok: false, error: 'شماره موبایل معتبر نیست.' };
  if (!settings.apiKey || !settings.patternCode || !settings.fromNumber) {
    return { ok: false, error: 'سرویس پیامک روی این سرور تنظیم نشده است.' };
  }
  const body = {
    sending_type: 'pattern',
    from_number: settings.fromNumber,
    code: settings.patternCode,
    recipients: [recipient],
    params: { [IPPANEL_CODE_VARIABLE]: String(code) },
  };
  try {
    const res = await fetchImpl(`${settings.baseUrl}/api/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: settings.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(IPPANEL_TIMEOUT_MS),
    });
    const payload = (await res.json().catch(() => null)) as {
      data?: { message_outbox_ids?: Array<string | number> } | null;
      meta?: { status?: boolean; message?: string } | null;
    } | null;
    const ids = payload?.data?.message_outbox_ids;
    if (res.ok && payload?.meta?.status !== false && Array.isArray(ids) && ids.length > 0) {
      return { ok: true, outboxId: String(ids[0]) };
    }
    // The API's own sentence (e.g. «اپراتور سر شماره ارسالی غیرفعال می‌باشد.»)
    // is the only useful hint an operator gets from the logs.
    const reason = payload?.meta?.message || `IPPANEL_HTTP_${res.status}`;
    return { ok: false, error: reason };
  } catch (err) {
    const name = (err as Error)?.name;
    return { ok: false, error: name === 'TimeoutError' ? 'IPPANEL_TIMEOUT' : 'IPPANEL_UNREACHABLE' };
  }
}

/**
 * Send one free-text message to a batch of recipients (IPPanel Edge
 * `webservice` sending type). The same text goes to every number in the
 * batch, so callers keep batches small (broadcast-admin.ts caps them) and
 * track delivery per recipient. Never throws.
 */
export async function sendBulkSms(
  message: string,
  recipients: string[],
  settings: IppanelSettings = ippanelSettings(),
  fetchImpl: FetchLike = fetch,
): Promise<SmsSendResult> {
  const text = String(message ?? '').trim();
  if (!text) return { ok: false, error: 'متن پیام خالی است.' };
  const numbers = Array.from(new Set(recipients.map((r) => normalizeIranPhone(r)).filter((r): r is string => Boolean(r))));
  if (numbers.length === 0) return { ok: false, error: 'شماره موبایل معتبری در این دسته نیست.' };
  if (!settings.apiKey || !settings.fromNumber) {
    return { ok: false, error: 'سرویس پیامک روی این سرور تنظیم نشده است.' };
  }
  const body = {
    sending_type: 'webservice',
    from_number: settings.fromNumber,
    message: text,
    params: { recipients: numbers },
  };
  try {
    const res = await fetchImpl(`${settings.baseUrl}/api/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: settings.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(IPPANEL_TIMEOUT_MS),
    });
    const payload = (await res.json().catch(() => null)) as {
      data?: { message_outbox_ids?: Array<string | number> } | null;
      meta?: { status?: boolean; message?: string } | null;
    } | null;
    const ids = payload?.data?.message_outbox_ids;
    if (res.ok && payload?.meta?.status !== false && Array.isArray(ids) && ids.length > 0) {
      return { ok: true, outboxId: String(ids[0]) };
    }
    const reason = payload?.meta?.message || `IPPANEL_HTTP_${res.status}`;
    return { ok: false, error: reason };
  } catch (err) {
    const name = (err as Error)?.name;
    return { ok: false, error: name === 'TimeoutError' ? 'IPPANEL_TIMEOUT' : 'IPPANEL_UNREACHABLE' };
  }
}
