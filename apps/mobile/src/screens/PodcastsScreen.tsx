/**
 * Podcasts screen — browse shows and episodes from /api/v1/podcasts.
 *
 * «هم‌نشین وب» layout: header + category chips, a tinted feature card for the
 * newest show, grouped episode rows (`.ep-row` with `.ep-num`), followed shows
 * as `.pl-item` rows and recommendations as `.pod-wide` rows.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '../ui/Icon';
import * as FileSystem from 'expo-file-system';
import { LinearGradient } from 'expo-linear-gradient';
import type { Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { getAllPodcastResumeMs } from '../podcast-resume';
import { selectPlayablePodcastEpisodes } from '../podcast-queue';
import { ambientForTrack, useAppTheme, type Theme } from '../theme';
import { EmptyState, Skeleton } from '../ui';
import {
  ActionBtn,
  CardBox,
  ChipRow,
  FilterChip,
  Pill,
  PLItem,
  RoundBtn,
  ScreenHead,
  SecRow,
} from '../ui/proto';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';

/**
 * The API (`apps/api/src/podcasts.ts`) speaks `episodeCount` / `streamUrl` /
 * `duration` and wraps the show list in `{ shows }`. Both spellings are
 * accepted here so the screen keeps working if the API grows the aliases.
 */
interface PodcastShow {
  id: string;
  title: string;
  author?: string | null;
  description?: string | null;
  coverUrl?: string | null;
  episodeCount?: number;
  _count?: { episodes?: number };
}

interface PodcastEpisode {
  id: string;
  title: string;
  /** Relative proxy path handed out by the API; null when the episode failed its probe. */
  streamPath?: string | null;
  playable?: boolean;
  duration?: number | null;
  durationSeconds?: number | null;
  publishedAt?: string | null;
}

/** Prototype category chips. The API has no category column, so we match on title/description words. */
const CATEGORIES: Array<{ id: string; label: string; words: string[] }> = [
  { id: 'all', label: 'همه', words: [] },
  { id: 'art', label: 'هنر و ادبیات', words: ['هنر', 'ادبیات', 'کتاب', 'شعر', 'موسیقی', 'خاطره', 'داستان', 'art', 'book', 'music'] },
  { id: 'science', label: 'علم و فناوری', words: ['علم', 'فناوری', 'دانش', 'تکنولوژی', 'science', 'tech'] },
  { id: 'comedy', label: 'کمدی', words: ['کمدی', 'خنده', 'طنز', 'comedy'] },
  { id: 'history', label: 'تاریخ', words: ['تاریخ', 'تاریخچه', 'history'] },
  { id: 'books', label: 'کتاب', words: ['کتاب', 'رمان', 'book'] },
];

export function PodcastsScreen({
  currentTrackId,
  onPlayEpisode,
  onOpenSearch,
}: {
  currentTrackId?: string;
  onPlayEpisode: (track: Track, list: Track[]) => void;
  onOpenSearch?: () => void;
}) {
  const { lang, isRTL, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [shows, setShows] = useState<PodcastShow[]>([]);
  const [selectedShow, setSelectedShow] = useState<PodcastShow | null>(null);
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([]);
  const [resumeMap, setResumeMap] = useState<Record<string, number>>({});
  const [bookmarks, setBookmarks] = useState<Array<{ id: string; title: string; atMs: number; streamUrl?: string; coverUrl?: string; author?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [category, setCategory] = useState('all');
  const [likedShows, setLikedShows] = useState<Record<string, boolean>>({});
  const showRequest = useRef(0);
  const [reloadNonce, setReloadNonce] = useState(0);

  const BOOKMARKS_FILE = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ''}podcast_bookmarks.json`;

  useEffect(() => {
    void FileSystem.getInfoAsync(BOOKMARKS_FILE)
      .then((info) => (info.exists ? FileSystem.readAsStringAsync(BOOKMARKS_FILE) : '[]'))
      .then((raw) => {
        const parsed = JSON.parse(raw) as Array<{ id: string; title: string; atMs: number; streamUrl?: string; coverUrl?: string; author?: string }>;
        if (Array.isArray(parsed)) setBookmarks(parsed);
      })
      .catch(() => {});
  }, [BOOKMARKS_FILE]);

  function toggleBookmark(ep: PodcastEpisode) {
    const id = `pod-${ep.id}`;
    const atMs = resumeMap[id] ?? 0;
    const exists = bookmarks.some((b) => b.id === id);
    const track = selectedShow ? toTrack(ep, selectedShow) : null;
    const next = exists
      ? bookmarks.filter((b) => b.id !== id)
      : [{ id, title: ep.title, atMs, streamUrl: track?.streamUrl, coverUrl: track?.coverUrl, author: track?.artistName }, ...bookmarks].slice(0, 30);
    setBookmarks(next);
    void FileSystem.writeAsStringAsync(BOOKMARKS_FILE, JSON.stringify(next)).catch(() => {});
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(false);
    void fetch(apiUrl('/api/v1/podcasts'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { shows?: PodcastShow[]; podcasts?: PodcastShow[] } | PodcastShow[] | null) => {
        if (!active) return;
        if (!d) { setLoadError(true); return; }
        const list = Array.isArray(d) ? d : (d.shows ?? d.podcasts ?? []);
        setShows(list);
      })
      .catch(() => { if (active) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadNonce]);

  async function openShow(show: PodcastShow) {
    const request = ++showRequest.current;
    setSelectedShow(show);
    // Never show the previous show's episode list under the new title while
    // the request is in flight or after it fails.
    setEpisodes([]);
    setDetailError(false);
    setDetailLoading(true);
    try {
      const [res, saved] = await Promise.all([
        fetch(apiUrl(`/api/v1/podcasts/${encodeURIComponent(show.id)}`)),
        getAllPodcastResumeMs(),
      ]);
      if (request !== showRequest.current) return;
      setResumeMap(saved);
      if (res.ok) {
        const d = (await res.json()) as { podcast?: { episodes?: PodcastEpisode[] }; episodes?: PodcastEpisode[] };
        if (request !== showRequest.current) return;
        setEpisodes(d.podcast?.episodes ?? d.episodes ?? []);
      } else {
        setDetailError(true);
      }
    } catch {
      if (request === showRequest.current) setDetailError(true);
    } finally {
      if (request === showRequest.current) setDetailLoading(false);
    }
  }

  function closeShow() {
    showRequest.current++;
    setSelectedShow(null);
    setEpisodes([]);
    setDetailError(false);
    setDetailLoading(false);
  }

  /** The API sends `duration` (seconds); `durationSeconds` was the old field name. */
  function episodeSeconds(ep: PodcastEpisode): number {
    return ep.duration ?? ep.durationSeconds ?? 0;
  }

  function toTrack(ep: PodcastEpisode, show: PodcastShow): Track {
    return {
      id: `pod-${ep.id}`,
      slug: `pod-${ep.id}`,
      title: ep.title,
      artistName: show.author || show.title,
      albumTitle: show.title,
      coverUrl: show.coverUrl ?? '',
      // Play through this server, never straight at the source host: the file
      // lives on Radio Javan's media domain, which a listener's network may not
      // reach at all (the same reason their artwork would not load). The API
      // proxies the bytes and forwards Range, so seeking still works.
      streamUrl: ep.streamPath
        ? absoluteUrl(ep.streamPath)
        : ep.playable === false
          ? ''
          : absoluteUrl(`/api/v1/podcasts/${encodeURIComponent(show.id)}/episodes/${encodeURIComponent(ep.id)}/stream`),
      duration: ep.duration ?? ep.durationSeconds ?? 0,
      qualityBitrate: 128,
      source: 'LOCAL',
      hasMeasuredStream: false,
    };
  }

  const playableEpisodes = useMemo(
    () => selectedShow ? episodes.map((ep) => toTrack(ep, selectedShow)) : [],
    [episodes, selectedShow],
  );
  const playableQueue = useMemo(
    () => selectPlayablePodcastEpisodes(episodes, playableEpisodes),
    [episodes, playableEpisodes],
  );

  const queuedByEpisode = useMemo(() => new Map(playableQueue.map(({ episode, track }) => [episode.id, track])), [playableQueue]);

  const showCount = (show: PodcastShow) => show.episodeCount ?? show._count?.episodes ?? 0;

  const matchesCategory = (show: PodcastShow, words: string[]) => {
    if (words.length === 0) return true;
    const hay = `${show.title} ${show.author ?? ''} ${show.description ?? ''}`.toLowerCase();
    return words.some((w) => hay.includes(w));
  };

  const activeCat = CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0]!;
  const categoryShows = shows.filter((s) => matchesCategory(s, activeCat.words));
  const featuredShow = categoryShows[0] ?? null;
  const restShows = categoryShows.slice(1);

  const featureCard = (show: PodcastShow, options?: { primaryLabel?: string; onPrimary?: () => void; secondaryLabel?: string; onSecondary?: () => void }) => {
    const liked = Boolean(likedShows[show.id]);
    return (
      <LinearGradient
        colors={[`${ambientForTrack(show.id)}38`, theme.card, theme.card]}
        locations={[0, 0.68, 1]}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.75, y: 1 }}
        style={styles.podFeature}
      >
        <View style={styles.pfTop}>
          <CoverArt uri={show.coverUrl ? absoluteUrl(show.coverUrl) : undefined} size={76} radius={14} />
          <View style={styles.pfMain}>
            <View style={{ marginBottom: 5 }}>
              <Pill label={lang === 'fa' ? 'قسمت تازه' : 'New episode'} />
            </View>
            <Text style={[styles.pfTitle, { textAlign: alignStart }]} numberOfLines={1}>
              {text(show.title)}
            </Text>
            <Text style={[styles.pfMeta, { textAlign: alignStart }]} numberOfLines={1}>
              {[
                show.author ? text(show.author) : null,
                showCount(show) > 0 ? `${num(showCount(show))} ${m.episodesUnit}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
        </View>
        {show.description ? (
          <Text style={[styles.pfDesc, { textAlign: alignStart }]} numberOfLines={3}>
            {text(show.description)}
          </Text>
        ) : null}
        <View style={styles.pfActions}>
          <ActionBtn
            label={options?.primaryLabel ?? (lang === 'fa' ? 'پخش قسمت‌ها' : 'Play episodes')}
            icon="play"
            onPress={options?.onPrimary ?? (() => void openShow(show))}
            accessibilityLabel={lang === 'fa' ? 'پخش قسمت‌ها' : 'Play episodes'}
          />
          <ActionBtn
            label={options?.secondaryLabel ?? (lang === 'fa' ? 'جزئیات' : 'Details')}
            variant="ghost"
            onPress={options?.onSecondary ?? (() => void openShow(show))}
            accessibilityLabel={lang === 'fa' ? 'جزئیات' : 'Details'}
          />
          <Pressable
            onPress={() => setLikedShows((prev) => ({ ...prev, [show.id]: !prev[show.id] }))}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityState={{ selected: liked }}
            accessibilityLabel={liked ? (lang === 'fa' ? 'برداشتن پسند' : 'Unlike') : (lang === 'fa' ? 'پسندیدن پادکست' : 'Like podcast')}
            style={styles.pfHeart}
          >
            <Ionicons name={liked ? 'heart' : 'heart-outline'} size={19} color={liked ? theme.accent : theme.muted} />
          </Pressable>
        </View>
      </LinearGradient>
    );
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      {selectedShow ? (
        <ScreenHead
          title={text(selectedShow.title)}
          sub={selectedShow.author ? text(selectedShow.author) : `${num(episodes.length)} ${m.episodesUnit}`}
          onBack={closeShow}
        />
      ) : (
        <ScreenHead
          title={m.podcastsHeading}
          sub={m.podcastsSub}
          actions={
            onOpenSearch ? (
              <RoundBtn
                name="search-outline"
                onPress={onOpenSearch}
                accessibilityLabel={lang === 'fa' ? 'جستجوی پادکست' : 'Search podcasts'}
              />
            ) : undefined
          }
        />
      )}

      {!selectedShow ? (
        <ChipRow>
          {CATEGORIES.map((cat) => (
            <FilterChip
              key={cat.id}
              label={cat.label}
              active={category === cat.id}
              onPress={() => setCategory(cat.id)}
            />
          ))}
        </ChipRow>
      ) : null}

      {detailLoading ? (
        <View style={{ gap: SPACE.sm }}>
          <View style={styles.skeletonTop}>
            <Skeleton height={76} width={76} radius={14} />
            <View style={{ flex: 1, gap: 6 }}>
              <Skeleton height={11} width="30%" />
              <Skeleton height={15} width="75%" />
              <Skeleton height={10} width="50%" />
            </View>
          </View>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={54} width="100%" radius={12} />
          ))}
        </View>
      ) : selectedShow && detailError ? (
        <Pressable
          onPress={() => void openShow(selectedShow)}
          style={[styles.retryCard]}
          accessibilityRole="button"
          accessibilityLabel={lang === 'fa' ? 'تلاش مجدد' : 'Retry'}
        >
          <Ionicons name="cloud-offline-outline" size={22} color={theme.muted} />
          <Text style={[styles.retryText, { textAlign: alignStart }]}>
            {lang === 'fa' ? 'دریافت قسمت‌ها ناموفق بود. برای تلاش دوباره بزنید.' : 'Could not load episodes. Tap to retry.'}
          </Text>
        </Pressable>
      ) : selectedShow ? (
        <>
          {featureCard(selectedShow, {
            primaryLabel: playableQueue.length > 0
              ? (lang === 'fa' ? 'پخش قسمت تازه' : 'Play latest')
              : (lang === 'fa' ? 'در دسترس نیست' : 'Unavailable'),
            onPrimary: () => {
              const [first] = playableQueue;
              if (first) onPlayEpisode(first.track, playableQueue.map(({ track }) => track));
            },
            secondaryLabel: lang === 'fa' ? 'نشان‌ها' : 'Bookmarks',
            onSecondary: () => {
              const first = episodes[0];
              if (first) toggleBookmark(first);
            },
          })}

          <View>
            <SecRow
              title={lang === 'fa' ? 'قسمت‌ها' : 'Episodes'}
              trailing={`${num(episodes.length)} ${m.episodesUnit}`}
            />
            {episodes.length === 0 ? (
              <Text style={[styles.emptyInline, { textAlign: alignStart }]}>
                {lang === 'fa' ? 'هنوز قسمتی برای این پادکست ثبت نشده است.' : 'No episodes for this podcast yet.'}
              </Text>
            ) : (
              <CardBox padded={false} style={{ marginTop: 8, paddingHorizontal: 12, paddingVertical: 6 }}>
                {episodes.map((ep, idx) => {
                  const playableTrack = queuedByEpisode.get(ep.id);
                  const isCurrent = playableTrack ? currentTrackId === playableTrack.id : false;
                  const disabled = !playableTrack;
                  const bm = bookmarks.some((b) => b.id === `pod-${ep.id}`);
                  const secs = episodeSeconds(ep);
                  const epNo = Math.max(1, (showCount(selectedShow) || episodes.length) - idx);
                  const resumeMs = resumeMap[`pod-${ep.id}`];
                  const metaParts = [
                    disabled
                      ? (lang === 'fa' ? 'استریم در دسترس نیست' : 'Stream unavailable')
                      : secs > 0
                        ? `${num(Math.max(1, Math.round(secs / 60)))} ${m.minutesUnit}`
                        : null,
                    !disabled && resumeMs
                      ? `${lang === 'fa' ? 'ادامه از' : 'Resume at'} ${num(Math.floor(resumeMs / 60000))}:${num(String(Math.floor((resumeMs % 60000) / 1000)).padStart(2, '0'))}`
                      : null,
                  ].filter(Boolean);
                  return (
                    <Pressable
                      key={ep.id}
                      disabled={disabled}
                      onPress={() => { if (playableTrack) onPlayEpisode(playableTrack, playableQueue.map(({ track }) => track)); }}
                      accessibilityRole="button"
                      accessibilityState={{ disabled, selected: isCurrent }}
                      accessibilityLabel={text(ep.title)}
                      style={({ pressed }) => [
                        styles.epRow,
                        { borderBottomColor: theme.border },
                        idx === episodes.length - 1 && { borderBottomWidth: 0 },
                        pressed && { backgroundColor: theme.surfaceElevated },
                        disabled && { opacity: 0.45 },
                      ]}
                    >
                      <View style={[styles.epNum, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
                        <Text style={[styles.epNumText, { color: isCurrent ? theme.accent : theme.accentText }]}>
                          {num(epNo)}
                        </Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          numberOfLines={1}
                          style={[styles.epTitle, { color: isCurrent ? theme.accent : theme.fg, textAlign: alignStart }]}
                        >
                          {text(ep.title)}
                        </Text>
                        {metaParts.length > 0 ? (
                          <Text style={[styles.epMeta, { textAlign: alignStart }]} numberOfLines={1}>
                            {metaParts.join(' · ')}
                          </Text>
                        ) : null}
                      </View>
                      <Pressable
                        onPress={(e) => { e.stopPropagation(); toggleBookmark(ep); }}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={bm ? (lang === 'fa' ? 'حذف نشانک' : 'Remove bookmark') : (lang === 'fa' ? 'نشان کردن' : 'Bookmark')}
                        accessibilityState={{ selected: bm }}
                        style={styles.epIcon}
                      >
                        <Ionicons name={bm ? 'bookmark' : 'bookmark-outline'} size={18} color={bm ? theme.accent : theme.muted} />
                      </Pressable>
                      <View style={styles.epIcon}>
                        <Ionicons
                          name={disabled ? 'ban-outline' : isCurrent ? 'pause-circle' : 'play'}
                          size={isCurrent ? 22 : 16}
                          color={isCurrent ? theme.accent : theme.muted}
                        />
                      </View>
                    </Pressable>
                  );
                })}
              </CardBox>
            )}
          </View>
        </>
      ) : loading ? (
        <View style={{ gap: 12 }}>
          <Skeleton height={36} width="70%" radius={999} />
          <Skeleton height={205} width="100%" radius={18} />
          <Skeleton height={20} width="35%" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={62} width="100%" radius={13} />
          ))}
        </View>
      ) : shows.length === 0 ? (
        <EmptyState
          icon={loadError ? 'cloud-offline-outline' : 'mic-outline'}
          title={loadError ? (lang === 'fa' ? 'خطا در دریافت لیست پادکست‌ها' : 'Failed to load podcasts') : m.emptyPodcasts}
          hint={loadError ? (lang === 'fa' ? 'اتصال شبکه را بررسی کنید.' : 'Check your network and retry.') : (lang === 'fa' ? 'پادکست‌ها از سرور کانژه می‌آیند.' : 'Podcasts come from the Kanzhe server.')}
          action={lang === 'fa' ? 'به‌روزرسانی' : 'Refresh'}
          onAction={() => setReloadNonce((n) => n + 1)}
        />
      ) : (
        <>
          {categoryShows.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="mic-outline" size={22} color={theme.muted} />
              <Text style={[styles.emptyInline, { textAlign: 'center' }]}>
                {lang === 'fa' ? 'در این دسته پادکستی پیدا نشد.' : 'No podcasts in this category.'}
              </Text>
              <ActionBtn
                label={lang === 'fa' ? 'نمایش همه' : 'Show all'}
                variant="ghost"
                small
                onPress={() => setCategory('all')}
              />
            </View>
          ) : (
            <>
              {featuredShow ? featureCard(featuredShow) : null}

              {restShows.length > 0 ? (
                <View style={{ gap: 8 }}>
                  <SecRow
                    title={lang === 'fa' ? 'پادکست‌های پیشنهادی' : 'Podcasts for you'}
                    trailing={num(categoryShows.length)}
                  />
                  <View style={styles.plList}>
                    {restShows.slice(0, 3).map((show) => (
                      <PLItem
                        key={show.id}
                        uri={show.coverUrl ? absoluteUrl(show.coverUrl) : undefined}
                        title={text(show.title)}
                        sub={[
                          show.author ? text(show.author) : null,
                          showCount(show) > 0 ? `${num(showCount(show))} ${m.episodesUnit}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        onPress={() => void openShow(show)}
                        icon={isRTL ? 'chevron-back' : 'chevron-forward'}
                        accessibilityLabel={text(show.title)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}

              {restShows.length > 3 ? (
                <View style={{ gap: 8 }}>
                  <SecRow title={lang === 'fa' ? 'شاید خوشت بیاید' : 'More to explore'} />
                  <View style={styles.wideList}>
                    {restShows.slice(3).map((show) => (
                      <Pressable
                        key={show.id}
                        onPress={() => void openShow(show)}
                        accessibilityRole="button"
                        accessibilityLabel={text(show.title)}
                        style={({ pressed }) => [
                          styles.podWide,
                          { backgroundColor: pressed ? theme.surfaceElevated : theme.card, borderColor: theme.border },
                        ]}
                      >
                        <CoverArt uri={show.coverUrl ? absoluteUrl(show.coverUrl) : undefined} size={58} radius={11} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={[styles.wideTitle, { textAlign: alignStart }]} numberOfLines={1}>
                            {text(show.title)}
                          </Text>
                          <Text style={[styles.wideSub, { textAlign: alignStart }]} numberOfLines={1}>
                            {[
                              show.author ? text(show.author) : null,
                              showCount(show) > 0 ? `${num(showCount(show))} ${m.episodesUnit}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </Text>
                        </View>
                        <View style={[styles.playBadge, { backgroundColor: theme.accentSoft }]}>
                          <Ionicons name="play" size={14} color={theme.accentText} />
                        </View>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              {bookmarks.length > 0 ? (
                <View style={{ gap: 8 }}>
                  <SecRow
                    title={lang === 'fa' ? 'اپیزودهای نشان‌شده' : 'Bookmarked Episodes'}
                    trailing={num(bookmarks.length)}
                  />
                  <CardBox padded={false} style={{ paddingHorizontal: 6 }}>
                    {bookmarks.map((bm, idx) => (
                      <Pressable
                        key={bm.id}
                        onPress={() => {
                          if (!bm.streamUrl) return;
                          const trk: Track = {
                            id: bm.id,
                            slug: bm.id,
                            title: bm.title,
                            artistName: bm.author || m.podcastsHeading,
                            coverUrl: bm.coverUrl ?? '',
                            streamUrl: bm.streamUrl,
                            duration: 0,
                            qualityBitrate: 128,
                            source: 'LOCAL',
                            hasMeasuredStream: false,
                          };
                          onPlayEpisode(trk, [trk]);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={text(bm.title)}
                        style={({ pressed }) => [
                          styles.bmRow,
                          indexLastBorder(idx === bookmarks.length - 1, theme),
                          pressed && { backgroundColor: theme.surfaceElevated },
                        ]}
                      >
                        <CoverArt uri={bm.coverUrl ? absoluteUrl(bm.coverUrl) : undefined} size={44} radius={9} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={[styles.epTitle, { color: theme.fg, textAlign: alignStart }]} numberOfLines={1}>
                            {text(bm.title)}
                          </Text>
                          {bm.atMs > 0 ? (
                            <Text style={[styles.epMeta, { textAlign: alignStart }]}>
                              {lang === 'fa' ? 'ذخیره‌شده در' : 'Saved at'} {num(Math.floor(bm.atMs / 60000))}:{num(String(Math.floor((bm.atMs % 60000) / 1000)).padStart(2, '0'))}
                            </Text>
                          ) : null}
                        </View>
                        <Pressable
                          onPress={(e) => {
                            e.stopPropagation();
                            const next = bookmarks.filter((b) => b.id !== bm.id);
                            setBookmarks(next);
                            void FileSystem.writeAsStringAsync(BOOKMARKS_FILE, JSON.stringify(next)).catch(() => {});
                          }}
                          hitSlop={8}
                          style={styles.epIcon}
                          accessibilityRole="button"
                          accessibilityLabel={lang === 'fa' ? 'حذف نشانک' : 'Remove bookmark'}
                        >
                          <Ionicons name="trash-outline" size={18} color={theme.muted} />
                        </Pressable>
                      </Pressable>
                    ))}
                  </CardBox>
                </View>
              ) : null}
            </>
          )}
        </>
      )}

      {!selectedShow && loading && shows.length > 0 ? (
        <ActivityIndicator size="small" color={theme.accent} />
      ) : null}
    </ScrollView>
  );
}

function indexLastBorder(last: boolean, theme: Theme) {
  return { borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth, borderBottomColor: theme.border };
}

const createStyles = (theme: Theme) => StyleSheet.create({
  scroll: { flex: 1, backgroundColor: theme.bg },
  // The mini player floats above the list; reserve its height so the last
  // row is not hidden underneath it.
  content: { paddingHorizontal: GUTTER, paddingTop: safeTopInset(SPACE.sm), paddingBottom: SPACE.xxl, gap: 14 },
  skeletonTop: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 15 },
  podFeature: {
    gap: 11,
    padding: 15,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: theme.border,
    overflow: 'hidden',
  },
  pfTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  pfMain: { flex: 1, minWidth: 0 },
  pfTitle: { color: theme.fg, fontFamily: FONT.black, fontSize: 14, lineHeight: 20 },
  pfMeta: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, marginTop: 2 },
  pfDesc: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, lineHeight: 20 },
  pfActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pfHeart: { marginStart: 'auto', width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  plList: { gap: 8 },
  wideList: { gap: 8 },
  podWide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 9,
    borderRadius: 13,
    borderWidth: 1,
  },
  wideTitle: { color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, lineHeight: 18 },
  wideSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, marginTop: 2 },
  playBadge: { width: 32, height: 32, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  epRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    minHeight: 54,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  epNum: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  epNumText: { fontFamily: FONT.black, fontSize: 11, fontVariant: ['tabular-nums'] },
  epTitle: { fontFamily: FONT.semi, fontSize: 12.5, lineHeight: 18 },
  epMeta: { fontFamily: FONT.regular, fontSize: 10, lineHeight: 15, color: theme.muted, marginTop: 2 },
  epIcon: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  bmRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 58,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  retryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 15,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  retryText: { flex: 1, color: theme.fg, fontFamily: FONT.semi, fontSize: 12.5, lineHeight: 19 },
  emptyCard: {
    alignItems: 'center',
    gap: 10,
    padding: 20,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  emptyInline: { color: theme.muted, fontFamily: FONT.regular, fontSize: 12, lineHeight: 19 },
});
