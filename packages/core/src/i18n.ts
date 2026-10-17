/**
 * i18n — the shared locale contract. Persian-first, with English as the second
 * locale. Apps render with `dir(locale)` and look strings up with `t(locale, key)`;
 * unknown locales fall back to Persian so a bad value never blanks the UI.
 */

export type Locale = 'fa' | 'en';

export const LOCALES: readonly Locale[] = ['fa', 'en'];

export const DEFAULT_LOCALE: Locale = 'fa';

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/** Writing direction for a locale. */
export function dir(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'fa' ? 'rtl' : 'ltr';
}

/** BCP-47 tag for `Intl.*` and `toLocaleString`. */
export function localeTag(locale: Locale): string {
  return locale === 'fa' ? 'fa-IR' : 'en-US';
}

const fa = {
  appName: 'جامیو موزیک',
  skipToContent: 'پرش به محتوای اصلی',
  search: 'جستوجو',
  searchPlaceholder: 'جستوجوی آهنگ، هنرمند…',
  login: 'ورود',
  register: 'ثبتنام',
  logout: 'خروج',
  email: 'ایمیل',
  password: 'رمز',
  displayName: 'نام نمایشی',
  play: 'پخش',
  pause: 'توقف',
  next: 'بعدی',
  previous: 'قبلی',
  download: 'دانلود',
  tracks: 'ترکها',
  playlists: 'پلیلیستها',
  artists: 'هنرمندان',
  profile: 'پروفایل',
  admin: 'پنل مدیریت',
  room: 'اتاق گوشدادن',
  noResults: 'نتیجهای نیست',
  pins: 'پین‌ها',
  guest: 'مهمان',
  wrapped: 'جمع‌بندی سال',
  queue: 'صف پخش',
  shuffle: 'پخش تصادفی',
  repeat: 'تکرار',
  speed: 'سرعت پخش',
  sleep: 'تایمر خواب',
  nowPlaying: 'در حال پخش',
  quality: 'کیفیت',
  likes: 'لایک‌شده‌ها',
  following: 'دنبال‌شده‌ها',
  recentPlays: 'پخش‌های اخیر',
  follow: 'دنبال کردن',
  unfollow: 'لغو دنبال',
  language: 'زبان',
  loading: 'در حال بارگذاری…',
  error: 'خطا',
  cancel: 'انصراف',
  save: 'ذخیره',
  close: 'بستن',
  add: 'افزودن',
  remove: 'حذف',
  edit: 'ویرایش',
  createPlaylist: 'پلی‌لیست جدید',
  importPlaylist: 'ورود پلی‌لیست',
  discover: 'کشف',
  off: 'خاموش',
  one: 'یکی',
  all: 'همه',
} as const;

export type MessageKey = keyof typeof fa;

const en: Record<MessageKey, string> = {
  appName: 'Jamio Music',
  skipToContent: 'Skip to main content',
  search: 'Search',
  searchPlaceholder: 'Search songs, artists…',
  login: 'Sign in',
  register: 'Sign up',
  logout: 'Sign out',
  email: 'Email',
  password: 'Password',
  displayName: 'Display name',
  play: 'Play',
  pause: 'Pause',
  next: 'Next',
  previous: 'Previous',
  download: 'Download',
  tracks: 'Tracks',
  playlists: 'Playlists',
  artists: 'Artists',
  profile: 'Profile',
  admin: 'Admin',
  room: 'Listening room',
  noResults: 'No results',
  pins: 'Pins',
  guest: 'Guest',
  wrapped: 'Year in review',
  queue: 'Queue',
  shuffle: 'Shuffle',
  repeat: 'Repeat',
  speed: 'Playback speed',
  sleep: 'Sleep timer',
  nowPlaying: 'Now playing',
  quality: 'Quality',
  likes: 'Liked',
  following: 'Following',
  recentPlays: 'Recent plays',
  follow: 'Follow',
  unfollow: 'Unfollow',
  language: 'Language',
  loading: 'Loading…',
  error: 'Error',
  cancel: 'Cancel',
  save: 'Save',
  close: 'Close',
  add: 'Add',
  remove: 'Remove',
  edit: 'Edit',
  createPlaylist: 'New playlist',
  importPlaylist: 'Import playlist',
  discover: 'Discover',
  off: 'Off',
  one: 'One',
  all: 'All',
};

const DICT: Record<Locale, Record<MessageKey, string>> = { fa, en };

/** Look up a message; falls back to Persian, then the key itself. */
export function t(locale: Locale, key: MessageKey): string {
  return DICT[locale]?.[key] ?? DICT[DEFAULT_LOCALE][key] ?? key;
}

export const messages = DICT;
