/**
 * Mobile-only strings and the locale-bound translator.
 *
 * The shared catalog lives in @kanzhe/core; these are the few strings that
 * only the two mobile-only screens use. They are named once here so moving them
 * into the catalog later is a single-file change. Persian remains the default.
 */
import {
  DEFAULT_LOCALE, t,
  type Locale, type MessageKey, type MessageParams,
} from '@kanzhe/core';
import {
  actionIsDeferred, actionIsWaiting, actionKind,
  type QueuedAction,
} from '../offline-actions';

export const LOCALE: Locale = DEFAULT_LOCALE;

/** `t()` bound to the app locale, so no screen hand-rolls a Persian literal. */
export const tr = (key: MessageKey, params?: MessageParams): string => t(LOCALE, key, params);

export const MOBILE_STRINGS = {
  notConfigured: 'تنظیم نشده',
  notConfiguredHint: 'EXPO_PUBLIC_API_URL را ست کن (مثلاً http://192.168.1.10:4001) و دوباره اجرا کن.',
  setupHelp: 'نحوه تنظیم',
  setupStep1: '۱. سرور API را روی شبکه محلی اجرا کن.',
  setupStep2: '۲. EXPO_PUBLIC_API_URL=http://<IP-دستگاه>:4001 را هنگام اجرای Expo تنظیم کن.',
  setupStep3: '۳. Expo را متوقف و دوباره اجرا کن (این مقدار موقع ساختن بسته خوانده می‌شود).',
  catalogFailed: 'بارگذاری کاتالوگ نشد',
  networkFailed: 'اتصال به سرور برقرار نشد',
  pinFailed: 'پین نشد — اتصال یا فایل موجود نیست',
  addToQueue: 'افزودن به صف',
  playNext: 'پخش بعدی',
  queued: 'به صف اضافه شد',
  playingNext: 'بعدی پخش می‌شود',
  alreadyQueued: 'از قبل در صف است',
  profiles: 'پروفایلها',
  activeProfile: 'پروفایل فعال',
  rooms: 'اتاقهای شنیدن با هم',
  roomHint: 'کد اتاق را از میزبان بگیر و وارد کن',
  roomCode: 'کد اتاق',
  joinRoom: 'پیوستن',
  roomJoined: 'به اتاق پیوستی',
  roomJoinFailed: 'پیوستن به اتاق نشد — کد را چک کن',
  roomActionFailed: 'انجام نشد — دوباره تلاش کن',
  roomNextForbidden: 'فقط میزبان یا اضافه‌کنندهٔ آهنگ می‌تواند بعدی را بزند',
  roomQueueEmpty: 'صف اتاق خالی است',
  roomNotIn: 'اول وارد یک اتاق شو',
  roomAddedToQueue: 'به صف اتاق اضافه شد',
  roomAddFailed: 'افزودن به صف اتاق نشد',
  roomQueueFull: 'صف اتاق پر است (حداکثر ۱۰۰ آهنگ)',
  // Offline action queue: an action is saved locally and replayed on reconnect.
  savedOffline: 'بدون اتصال — عملیات ذخیره شد و پس از اتصال ارسال می‌شود',
  replayDone: 'عملیات ذخیره‌شده ارسال شد',
  replayPartial: 'برخی عملیات ارسال نشد — فهرست تعارضات را ببین',
  actionFailed: 'عملیات انجام نشد — دوباره تلاش کن',
  reauthRequired: 'نشست پایان یافته است — برای ادامه دوباره وارد شو',
  kidPinRequired: 'برای خروج از حالت کودک، پین والدین را وارد کنید',
  likeTrack: 'پسندیدن',
  unlikeTrack: 'حذف پسند',
  addToPlaylist: 'افزودن به پلیلیست',
  pickPlaylist: 'انتخاب پلیلیست برای',
  noPlaylists: 'پلیلیستی یافت نشد',
  // Explicit offline mode + visible queue / conflicts (mobile-only screens).
  onlineMode: 'آنلاین',
  offlineModeOn: 'حالت آفلاین',
  offlineTurnOn: 'روشن کردن حالت آفلاین',
  offlineTurnOff: 'خاموش کردن حالت آفلاین',
  offlineBadge: 'صف عملیات آفلاین',
  pendingTitle: 'عملیات در انتظار',
  pendingEmpty: 'عملیاتی در انتظار نیست',
  conflictsTitle: 'عملیات انجام نشده',
  conflictsEmpty: 'تعارضی وجود ندارد',
  conflictError: 'خطا',
  dismissConflict: 'حذف',
  dismissAllConflicts: 'حذف همه',
  kindLike: 'پسندیدن',
  kindUnlike: 'حذف پسند',
  kindPlaylist: 'پلیلیست',
  kindPlay: 'پخش',
  kindOther: 'عملیات',
  statusReady: 'آماده ارسال',
  statusWaiting: 'در انتظار تلاش مجدد',
  // Per-conflict resolution: the listener decides whose version wins.
  retryNow: 'تلاش مجدد',
  serverWins: 'نسخه سرور',
  localWins: 'نسخه محلی',
  statusDeferred: 'به تعویق افتاده',
  replayDeferred: 'ارسال عملیات معوق',
  conflictRetryDone: 'عملیات دوباره در صف قرار گرفت',
  conflictServerDone: 'نسخه سرور پذیرفته شد',
  conflictLocalDone: 'عملیات محلی به تعویق افتاد',
  deferredReleased: 'عملیات معوق ارسال شد',
  speed: 'سرعت',
  close: 'بستن',
  lyricsMissing: 'متنی یافت نشد',
  repeatAll: 'تکرار همه',
  repeatOne: 'تکرار این آهنگ',
  repeatOff: 'تکرار خاموش',
} as const;

/** Farsi label for a pending action's kind. */
export function pendingKindLabel(action: QueuedAction): string {
  switch (actionKind(action)) {
    case 'like': return MOBILE_STRINGS.kindLike;
    case 'unlike': return MOBILE_STRINGS.kindUnlike;
    case 'playlist': return MOBILE_STRINGS.kindPlaylist;
    case 'play': return MOBILE_STRINGS.kindPlay;
    default: return MOBILE_STRINGS.kindOther;
  }
}

/** Farsi label for a pending action's replay state. */
export function pendingStatusLabel(action: QueuedAction): string {
  if (actionIsDeferred(action)) return MOBILE_STRINGS.statusDeferred;
  return actionIsWaiting(action)
    ? MOBILE_STRINGS.statusWaiting
    : MOBILE_STRINGS.statusReady;
}
