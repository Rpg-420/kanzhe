/**
 * Podcasts screen — browse shows and episodes from /api/v1/podcasts.
 *
 * Editorial Utility: compact 2-up show grid with one unified radius, hairline
 * episode rows at a steady 48px rhythm, and resume / bookmark state carried on
 * the row rather than in a separate panel.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '../ui/Icon';
import * as FileSystem from 'expo-file-system';
import type { Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { getAllPodcastResumeMs } from '../podcast-resume';
import { TOUCH_TARGET, useAppTheme, type Theme } from '../theme';
import { EmptyState, PressableScale, SectionHeader, Skeleton, Spinner, typeStyle } from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE } from '../ui/tokens';

/**
 * The API (`apps/api/src/podcasts.ts`) speaks `episodeCount` / `streamUrl` /
 * `duration` and wraps the show list in `{ shows }`. This screen used to read
 * `_count.episodes` / `audioUrl` / `durationSeconds` and `{ podcasts }` — every
 * one of those misses, so the tab rendered as an empty list. Both spellings are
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

export function PodcastsScreen({
  currentTrackId,
  onPlayEpisode,
}: {
  currentTrackId?: string;
  onPlayEpisode: (track: Track, list: Track[]) => void;
}) {
  const { lang, isRTL, rowDir, alignStart, m, num, text } = useAppLang();
  const { width: winWidth } = useWindowDimensions();
  const { theme } = useAppTheme();
  const showTile = Math.floor((winWidth - GUTTER * 2 - SPACE.md) / 2);
  const styles = useMemo(() => createStyles(theme, rowDir), [theme, rowDir]);
  const [shows, setShows] = useState<PodcastShow[]>([]);
  const [selectedShow, setSelectedShow] = useState<PodcastShow | null>(null);
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([]);
  const [resumeMap, setResumeMap] = useState<Record<string, number>>({});
  const [bookmarks, setBookmarks] = useState<Array<{ id: string; title: string; atMs: number; streamUrl?: string; coverUrl?: string; author?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [detailError, setDetailError] = useState(false);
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
    setLoading(true);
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
      if (request === showRequest.current) setLoading(false);
    }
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
      // The API hands out the proxy path; the app never sees the upstream host.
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

  const playableEpisodes = selectedShow
    ? episodes.map((ep) => toTrack(ep, selectedShow))
    : [];

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={[styles.headerRow, { flexDirection: rowDir }]}>
        {selectedShow ? (
          <Pressable
            onPress={() => { setSelectedShow(null); setEpisodes([]); }}
            style={[styles.backBtn, { flexDirection: rowDir }]}
            accessibilityRole="button"
            accessibilityLabel={m.allPodcasts}
          >
            <Ionicons name={isRTL ? 'arrow-forward' : 'arrow-back'} size={18} color={theme.fg} />
            <Text style={[styles.backText, { textAlign: alignStart }]}>{m.allPodcasts}</Text>
          </Pressable>
        ) : (
          <Text style={[styles.heading, { textAlign: alignStart }]}>{m.podcastsHeading}</Text>
        )}
      </View>

      {loading && selectedShow ? (
        <View style={{ gap: SPACE.sm }}>
          <View style={{ flexDirection: rowDir, gap: SPACE.md, alignItems: 'center' }}>
            <Skeleton height={88} width={88} radius={RADIUS.sm} />
            <View style={{ flex: 1, gap: SPACE.xs }}>
              <Skeleton height={14} width="80%" />
              <Skeleton height={11} width="45%" />
            </View>
          </View>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={48} width="100%" radius={RADIUS.sm} />
          ))}
        </View>
      ) : loading ? (
        <Spinner />
      ) : null}

      {selectedShow && !loading && detailError && (
        <Pressable
          onPress={() => void openShow(selectedShow)}
          style={[styles.showHero, { flexDirection: rowDir }]}
          accessibilityRole="button"
        >
          <Ionicons name="cloud-offline-outline" size={22} color={theme.muted} />
          <View style={{ flex: 1, gap: SPACE.xxs }}>
            <Text style={[styles.showTitle, { textAlign: alignStart }]}>
              {lang === 'fa' ? 'دریافت قسمت‌ها ناموفق بود — برای تلاش مجدد بزنید' : 'Could not load episodes — tap to retry'}
            </Text>
          </View>
        </Pressable>
      )}

      {selectedShow ? (
        <View style={{ gap: SPACE.sm }}>
          <View style={[styles.showHero, { flexDirection: rowDir }]}>
            <CoverArt uri={selectedShow.coverUrl ? absoluteUrl(selectedShow.coverUrl) : undefined} size={88} radius={RADIUS.sm} />
            <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
              <Text style={[styles.showTitle, { textAlign: alignStart }]}>{text(selectedShow.title)}</Text>
              {selectedShow.author ? (
                <Text style={[styles.showAuthor, { textAlign: alignStart }]}>{text(selectedShow.author)}</Text>
              ) : null}
              <Text style={[styles.showMeta, { textAlign: alignStart }]}>{num(episodes.length)} {m.episodesUnit}</Text>
            </View>
          </View>

          <View style={styles.group}>
            {episodes.map((ep, idx) => {
              const trk = playableEpisodes[idx]!;
              const isCurrent = currentTrackId === trk.id;
              const disabled = ep.playable === false || !trk.streamUrl;
              const bm = bookmarks.some((b) => b.id === `pod-${ep.id}`);
              return (
                <PressableScale
                  key={ep.id}
                  disabled={disabled}
                  onPress={() => { if (!disabled) onPlayEpisode(trk, playableEpisodes.filter((x) => Boolean(x.streamUrl))); }}
                  accessibilityLabel={text(ep.title)}
                  accessibilityState={{ disabled, selected: isCurrent }}
                >
                  <View
                    style={[
                      styles.epRow,
                      { flexDirection: rowDir },
                      isCurrent && styles.epRowActive,
                      disabled && { opacity: 0.45 },
                    ]}
                  >
                    <View style={styles.epAction}>
                      <Ionicons
                        name={disabled ? 'ban-outline' : isCurrent ? 'pause-circle' : 'play-circle'}
                        size={28}
                        color={isCurrent ? theme.accent : theme.fg}
                      />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
                      <Text numberOfLines={2} style={[styles.epTitle, { textAlign: alignStart }, isCurrent && { color: theme.accent }]}>
                        {text(ep.title)}
                      </Text>
                      {(disabled || episodeSeconds(ep) > 0 || resumeMap[`pod-${ep.id}`]) ? (
                        <Text style={[styles.epMeta, { textAlign: alignStart }]}>
                          {disabled ? (lang === 'fa' ? 'استریم در دسترس نیست' : 'Stream unavailable') : ''}
                          {!disabled && episodeSeconds(ep) > 0 ? `${num(Math.max(1, Math.round(episodeSeconds(ep) / 60)))} ${m.minutesUnit}` : ''}
                          {!disabled && resumeMap[`pod-${ep.id}`]
                            ? ` · ${lang === 'fa' ? 'ادامه از دقیقه' : 'Resume at'} ${num(Math.floor(resumeMap[`pod-${ep.id}`]! / 60000))}:${num(String(Math.floor((resumeMap[`pod-${ep.id}`]! % 60000) / 1000)).padStart(2, '0'))}`
                            : ''}
                        </Text>
                      ) : null}
                    </View>
                    <Pressable
                      onPress={() => toggleBookmark(ep)}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      style={styles.epAction}
                      accessibilityRole="button"
                      accessibilityLabel={bm ? (lang === 'fa' ? 'حذف نشانک' : 'Remove bookmark') : (lang === 'fa' ? 'نشان کردن' : 'Bookmark')}
                      accessibilityState={{ selected: bm }}
                    >
                      <Ionicons
                        name={bm ? 'bookmark' : 'bookmark-outline'}
                        size={20}
                        color={bm ? theme.accent : theme.muted}
                      />
                    </Pressable>
                  </View>
                </PressableScale>
              );
            })}
          </View>
        </View>
      ) : shows.length === 0 && !loading ? (
        <EmptyState
          icon={loadError ? 'cloud-offline-outline' : 'mic-outline'}
          title={loadError ? (lang === 'fa' ? 'خطا در دریافت لیست پادکست‌ها' : 'Failed to load podcasts') : m.emptyPodcasts}
          hint={loadError ? (lang === 'fa' ? 'اتصال شبکه را بررسی کنید.' : 'Check your network and retry.') : (lang === 'fa' ? 'پادکست‌ها از سرور کانژه می‌آیند.' : 'Podcasts come from the Kanzhe server.')}
          action={lang === 'fa' ? 'به‌روزرسانی' : 'Refresh'}
          onAction={() => setReloadNonce((n) => n + 1)}
        />
      ) : (
        <View style={{ gap: SPACE.lg }}>
          {bookmarks.length > 0 && (
            <View style={{ gap: SPACE.xxs }}>
              <SectionHeader
                title={`${lang === 'fa' ? 'اپیزودهای نشان‌شده' : 'Bookmarked Episodes'} (${num(bookmarks.length)})`}
                icon="bookmark"
              />
              {bookmarks.map((bm) => (
                <PressableScale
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
                  accessibilityLabel={text(bm.title)}
                >
                  <View style={[styles.epRow, { flexDirection: rowDir }]}>
                    <View style={styles.epAction}>
                      <Ionicons name="bookmark" size={20} color={theme.accent} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
                      <Text numberOfLines={1} style={[styles.epTitle, { textAlign: alignStart }]}>{text(bm.title)}</Text>
                      {bm.atMs > 0 && (
                        <Text style={[styles.epMeta, { textAlign: alignStart }]}>
                          {lang === 'fa' ? 'ذخیره‌شده در' : 'Saved at'} {num(Math.floor(bm.atMs / 60000))}:{num(String(Math.floor((bm.atMs % 60000) / 1000)).padStart(2, '0'))}
                        </Text>
                      )}
                    </View>
                    <Pressable
                      onPress={() => {
                        const next = bookmarks.filter((b) => b.id !== bm.id);
                        setBookmarks(next);
                        void FileSystem.writeAsStringAsync(BOOKMARKS_FILE, JSON.stringify(next)).catch(() => {});
                      }}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      style={styles.epAction}
                      accessibilityRole="button"
                      accessibilityLabel={lang === 'fa' ? 'حذف نشانک' : 'Remove bookmark'}
                    >
                      <Ionicons name="trash-outline" size={18} color={theme.muted} />
                    </Pressable>
                  </View>
                </PressableScale>
              ))}
            </View>
          )}
          <View style={[styles.grid, { flexDirection: rowDir }]}>
            {shows.map((show) => (
              <PressableScale
                key={show.id}
                onPress={() => void openShow(show)}
                style={[styles.showCard, { width: showTile }]}
                accessibilityLabel={text(show.title)}
              >
                <CoverArt uri={show.coverUrl ? absoluteUrl(show.coverUrl) : undefined} size={showTile} radius={RADIUS.sm} />
                <View style={{ gap: SPACE.xxs, paddingHorizontal: SPACE.xxs, paddingTop: SPACE.xs }}>
                  <Text numberOfLines={1} style={[styles.cardTitle, { textAlign: 'center' }]}>
                    {text(show.title)}
                  </Text>
                  <Text numberOfLines={1} style={[styles.cardSub, { textAlign: 'center' }]}>
                    {show.episodeCount ? `${num(show.episodeCount)} ${m.episodesUnit}` : text(show.author || '')}
                  </Text>
                </View>
              </PressableScale>
            ))}
          </View>
        </View>
      )}
    </ScrollView>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse') => StyleSheet.create({
  scroll: { flex: 1, backgroundColor: theme.bg },
  // The mini player floats above the list; reserve its height so the last
  // row is not hidden underneath it.
  content: { paddingHorizontal: GUTTER, paddingTop: SPACE.md, paddingBottom: 120, gap: SPACE.lg },
  headerRow: { alignItems: 'center', minHeight: TOUCH_TARGET },
  heading: { ...typeStyle(TYPE.title), color: theme.fg, fontFamily: FONT.black },
  backBtn: {
    flexDirection: rowDir,
    alignItems: 'center',
    minHeight: TOUCH_TARGET,
    gap: SPACE.xs,
    backgroundColor: theme.card,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  backText: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  group: { gap: SPACE.xxs },
  grid: { flexWrap: 'wrap', gap: SPACE.md },
  showCard: {
    gap: SPACE.sm,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    borderRadius: RADIUS.md,
    padding: SPACE.sm,
  },
  cardTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  cardSub: { ...typeStyle(TYPE.caption), color: theme.muted },
  showHero: {
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: theme.card,
    padding: SPACE.md,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  showTitle: { ...typeStyle(TYPE.heading), color: theme.fg },
  showAuthor: { ...typeStyle(TYPE.caption), color: theme.accent },
  showMeta: { ...typeStyle(TYPE.mono), color: theme.muted },
  epRow: {
    alignItems: 'center',
    gap: SPACE.sm,
    minHeight: TOUCH_TARGET,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    borderRadius: RADIUS.sm,
    padding: SPACE.sm,
  },
  epRowActive: { borderColor: theme.accent, backgroundColor: theme.surfaceElevated },
  epTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  epMeta: { ...typeStyle(TYPE.caption), color: theme.muted },
  epAction: { width: 44, height: 44, borderRadius: RADIUS.pill, alignItems: 'center', justifyContent: 'center' },
});
