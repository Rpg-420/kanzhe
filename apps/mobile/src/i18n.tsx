/**
 * Strict Bilingual Localization & RTL/LTR Context for Kanzhe Radio Mobile.
 * Separates Persian (fa, RTL) and English (en, LTR) completely with zero mixing.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import { normalizePersian, toPersianDigits } from './persian';

export type AppLang = 'fa' | 'en';

const LANG_KEY = 'jm_app_lang';

const STRINGS = {
  fa: {
    brand: 'کانژه',
    preparingStream: 'در حال آماده‌سازی…',
    morning: 'صبح بخیر',
    afternoon: 'عصر بخیر',
    evening: 'شب بخیر',
    online: 'آنلاین',
    offline: 'آفلاین',
    tabHome: 'خانه',
    tabExplore: 'کاوش',
    tabLibrary: 'کتابخانه',
    tabPodcasts: 'پادکست',
    tabProfile: 'اتاق و من',
    filterAll: 'همه',
    filterMusic: 'موسیقی',
    filterAlbums: 'آلبوم‌ها',
    filterPlaylists: 'پلی‌لیست‌ها',
    aiMixTitle: 'میکس هوشمند لحظه‌ای',
    aiMixSub: 'حال و هوایت را انتخاب کن تا پلی‌لیست اختصاصی برایت بسازیم',
    moodGym: 'باشگاه',
    moodChill: 'آرامش',
    moodDrive: 'جاده',
    moodParty: 'مهمانی',
    moodCafe: 'کافه',
    moodRain: 'باران',
    moodSleep: 'خواب',
    moodFocus: 'تمرکز',
    trendingWeek: 'داغ‌ترین‌های هفته',
    smartPlaylists: 'پلی‌لیست‌های هوشمند',
    newAlbums: 'تازه‌ترین آلبوم‌ها',
    popularArtists: 'هنرمندان محبوب',
    tracksUnit: 'قطعه',
    smartMixFallback: 'میکس هوشمند',
    exploreHeading: 'کاوش و جستجو',
    localCatalog: 'کاتالوگ داخلی',
    onlineDiscover: 'کشف آنلاین',
    searchLocalPh: 'جستجوی آهنگ، خواننده یا آلبوم...',
    searchOnlinePh: 'جستجو در منابع آنلاین...',
    searchGo: 'بگرد',
    aiBoxPh: 'توصیف میکس هوش مصنوعی (مثلاً: پاپ شبانه)',
    aiBuild: 'بساز',
    browseByGenre: 'مرور بر اساس سبک',
    singles: 'تک‌آهنگ‌ها',
    albums: 'آلبوم‌ها',
    allTracks: 'همه قطعات',
    searchResults: 'نتایج جستجو',
    genreLabel: 'سبک',
    onlineResults: 'نتایج آنلاین',
    onlineAlbums: 'آلبوم‌های آنلاین',
    libraryHeading: 'کتابخانه من',
    subPlaylists: 'پلی‌لیست‌ها',
    subLikes: 'پسندیده‌ها',
    subOffline: 'آفلاین',
    subDownloads: 'دانلود مستقیم',
    subQueue: 'صف پخش',
    newPlaylistPh: 'نام پلی‌لیست جدید...',
    createBtn: 'ساخت',
    blendTitle: 'ساخت میکس مشترک',
    blendSub: 'ترکیب سلیقه موسیقی شما با دوستان',
    playlistTag: 'پلی‌لیست',
    emptyPlaylists: 'هنوز پلی‌لیستی نداری.',
    emptyLikes: 'هنوز هیچ آهنگی را لایک نکرده‌ای.',
    emptyOffline: 'هیچ آهنگی برای پخش آفلاین ذخیره نشده است.',
    emptyDownloads: 'فایل دانلود مستقیمی وجود ندارد. از امکانات پلیر دانلود مستقیم را بزن.',
    emptyQueue: 'صف پخش خالی است.',
    podcastsHeading: 'پادکست‌ها',
    allPodcasts: 'همه پادکست‌ها',
    episodesUnit: 'اپیزود',
    minutesUnit: 'دقیقه',
    emptyPodcasts: 'هنوز پادکستی در سرور ثبت نشده است.',
    profileHeading: 'اتاق و پروفایل',
    logout: 'خروج',
    likedStat: 'پسندیده',
    playlistStat: 'پلی‌لیست',
    followedStat: 'دنبال‌شده',
    languageTitle: 'زبان برنامه',
    activeProfile: 'پروفایل فعال',
    followedArtists: 'هنرمندان دنبال‌شده',
    badgesTitle: 'نشان‌های شنیداری',
    badgeUnlocked: 'باز شده',
    adminPanelTitle: 'پنل مدیریت اپلیکیشن',
    recapTitle: 'مرور آمار شنیداری من',
    changeServer: 'تغییر آدرس سرور',
    nowPlaying: 'در حال پخش',
    carMode: 'حالت رانندگی',
    lyricsTab: 'متن آهنگ',
    queueTab: 'صف پخش',
    toolsTab: 'امکانات',
    toolsTitle: 'ابزارها و امکانات پخش',
    commentsTitle: 'نظرات',
    sleepTimer: 'تایمر خواب',
    speedLabel: 'سرعت',
    storyCard: 'کارت استوری',
    directDownload: 'دانلود مستقیم',
    downloaded: 'دانلود شد',
    addToPlaylist: 'افزودن به پلی‌لیست',
    albumPage: 'صفحه آلبوم',
    secondsUnit: 'ثانیه',
    translateBtn: 'ترجمه فارسی',
    noComments: 'هنوز نظری ثبت نشده است',
    liveQueueTitle: 'صف پخش زنده',
    shareStats: 'اشتراک‌گذاری آمار',
    topGenre: 'سبک غالب',
    topArtist: 'هنرمند برتر شما',
    close: 'بستن',
  },
  en: {
    brand: 'Kanzhe Radio',
    preparingStream: 'Preparing…',
    morning: 'Good morning',
    afternoon: 'Good afternoon',
    evening: 'Good evening',
    online: 'Online',
    offline: 'Offline',
    tabHome: 'Home',
    tabExplore: 'Explore',
    tabLibrary: 'Library',
    tabPodcasts: 'Podcasts',
    tabProfile: 'Profile',
    filterAll: 'All',
    filterMusic: 'Music',
    filterAlbums: 'Albums',
    filterPlaylists: 'Playlists',
    aiMixTitle: 'Instant Smart Mix',
    aiMixSub: 'Pick your mood to build a personalized queue right now',
    moodGym: 'Workout',
    moodChill: 'Chill',
    moodDrive: 'Drive',
    moodParty: 'Party',
    moodCafe: 'Cafe',
    moodRain: 'Rain',
    moodSleep: 'Sleep',
    moodFocus: 'Focus',
    trendingWeek: 'Trending This Week',
    smartPlaylists: 'Smart Playlists',
    newAlbums: 'New Albums',
    popularArtists: 'Popular Artists',
    tracksUnit: 'tracks',
    smartMixFallback: 'Smart Mix',
    exploreHeading: 'Explore & Search',
    localCatalog: 'Library Catalog',
    onlineDiscover: 'Online Discover',
    searchLocalPh: 'Search songs, artists, or albums...',
    searchOnlinePh: 'Search online sources...',
    searchGo: 'Search',
    aiBoxPh: 'Describe an AI mix (e.g. late night chill)',
    aiBuild: 'Build',
    browseByGenre: 'Browse by Genre',
    singles: 'Singles',
    albums: 'Albums',
    allTracks: 'All Tracks',
    searchResults: 'Search Results',
    genreLabel: 'Genre',
    onlineResults: 'Online Results',
    onlineAlbums: 'Online Albums',
    libraryHeading: 'My Library',
    subPlaylists: 'Playlists',
    subLikes: 'Liked',
    subOffline: 'Offline',
    subDownloads: 'Downloads',
    subQueue: 'Queue',
    newPlaylistPh: 'New playlist name...',
    createBtn: 'Create',
    blendTitle: 'Create Shared Blend',
    blendSub: 'Mix your music taste with friends',
    playlistTag: 'Playlist',
    emptyPlaylists: 'No playlists yet.',
    emptyLikes: 'No liked tracks yet.',
    emptyOffline: 'No tracks pinned for offline playback.',
    emptyDownloads: 'No direct downloads yet. Use Direct Download in the player.',
    emptyQueue: 'Playback queue is empty.',
    podcastsHeading: 'Podcasts',
    allPodcasts: 'All Podcasts',
    episodesUnit: 'episodes',
    minutesUnit: 'min',
    emptyPodcasts: 'No podcasts available yet.',
    profileHeading: 'Rooms & Profile',
    logout: 'Sign out',
    likedStat: 'Liked',
    playlistStat: 'Playlists',
    followedStat: 'Following',
    languageTitle: 'App Language',
    activeProfile: 'Active Profile',
    followedArtists: 'Followed Artists',
    badgesTitle: 'Listening Badges',
    badgeUnlocked: 'Unlocked',
    adminPanelTitle: 'App Management Console',
    recapTitle: 'My Listening Recap',
    changeServer: 'Change Server URL',
    nowPlaying: 'Now Playing',
    carMode: 'Car Mode',
    lyricsTab: 'Lyrics',
    queueTab: 'Queue',
    toolsTab: 'Tools',
    toolsTitle: 'Playback Tools & Actions',
    commentsTitle: 'Comments',
    sleepTimer: 'Sleep Timer',
    speedLabel: 'Speed',
    storyCard: 'Story Card',
    directDownload: 'Direct Download',
    downloaded: 'Downloaded',
    addToPlaylist: 'Add to Playlist',
    albumPage: 'Open Album',
    secondsUnit: 'sec',
    translateBtn: 'Translate',
    noComments: 'No comments yet',
    liveQueueTitle: 'Live Queue',
    shareStats: 'Share Recap',
    topGenre: 'Top Genre',
    topArtist: 'Your Top Artist',
    close: 'Close',
  },
} as const;

export type AppStrings = { [K in keyof typeof STRINGS.fa]: string };

interface AppLangContextValue {
  lang: AppLang;
  setLang: (next: AppLang) => void;
  isRTL: boolean;
  rowDir: 'row' | 'row-reverse';
  alignStart: 'left' | 'right';
  m: AppStrings;
  num: (v: string | number) => string;
  text: (s: string) => string;
}

const AppLangContext = createContext<AppLangContextValue | null>(null);

export function AppLangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<AppLang>('fa');

  useEffect(() => {
    void SecureStore.getItemAsync(LANG_KEY)
      .then((saved) => {
        if (saved === 'fa' || saved === 'en') setLangState(saved);
      })
      .catch(() => {});
  }, []);

  const setLang = useCallback((next: AppLang) => {
    setLangState(next);
    void SecureStore.setItemAsync(LANG_KEY, next).catch(() => {});
  }, []);

  const value = useMemo<AppLangContextValue>(() => {
    const isRTL = lang === 'fa';
    // Direction is owned by the containers (`direction: 'rtl'` on the root and on
    // every modal), so a row is a row: reversing again here produced double-flips
    // wherever a nested view already inherited the direction.
    return {
      lang,
      setLang,
      isRTL,
      rowDir: 'row' as const,
      alignStart: isRTL ? 'right' : 'left',
      m: STRINGS[lang],
      num: (v) => (isRTL ? toPersianDigits(v) : String(v)),
      text: (s) => (isRTL ? normalizePersian(s) : s),
    };
  }, [lang, setLang]);

  return <AppLangContext.Provider value={value}>{children}</AppLangContext.Provider>;
}


/**
 * Yoga direction for a container.
 *
 * The app is Persian-first, so the *root* — not each row — decides the reading
 * direction: every `flexDirection: 'row'` inside then lays out right-to-left, and
 * padding/absolute offsets follow too. Doing it per-row was the reason some
 * panels mirrored and others did not.
 */
export const directionStyle = (rtl: boolean) => ({ direction: rtl ? 'rtl' : 'ltr' } as const);

export function useAppLang(): AppLangContextValue {
  const ctx = useContext(AppLangContext);
  if (!ctx) {
    return {
      lang: 'fa',
      setLang: () => {},
      isRTL: true,
      rowDir: 'row' as const,
      alignStart: 'right',
      m: STRINGS.fa,
      num: toPersianDigits,
      text: normalizePersian,
    };
  }
  return ctx;
}
