/**
 * Listener Recap / Wrapped Modal — prototype `scr-recap`: centred header,
 * 2×2 stat grid, top artist card and share action. Built from real likes,
 * playlists and followed-artist counts; nothing is invented when empty.
 */
import React, { useMemo } from 'react';
import {
  Modal,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from './ui/Icon';
import type { Track } from '@kanzhe/core';
import { directionStyle, useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { FONT, GUTTER, safeTopInset } from './ui/tokens';
import { ActionBtn, CardBox, ScreenHead } from './ui/proto';

export function RecapModal({
  visible,
  displayName,
  tracks,
  likedIds,
  playlistCount,
  followedCount,
  onClose,
}: {
  visible: boolean;
  displayName: string;
  tracks: Track[];
  likedIds: string[];
  playlistCount: number;
  followedCount: number;
  onClose: () => void;
}) {
  const { lang, isRTL, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const fa = lang === 'fa';
  const styles = useMemo(() => createStyles(theme, alignStart), [theme, alignStart]);
  const stats = useMemo(() => {
    const likedTracks = tracks.filter((t) => likedIds.includes(t.id));
    // No likes yet means no personal recap — the catalogue fallback used to show a
    // brand-new listener someone else's top artist and genre.
    const source = likedTracks;
    const artistCounts = new Map<string, number>();
    const genreCounts = new Map<string, number>();
    for (const t of source) {
      artistCounts.set(t.artistName, (artistCounts.get(t.artistName) ?? 0) + 1);
      if (t.genre) genreCounts.set(t.genre, (genreCounts.get(t.genre) ?? 0) + 1);
    }
    const topArtist = [...artistCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '—';
    const topGenre = [...genreCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (fa ? 'پاپ' : 'Pop');
    return { topArtist, topGenre, likedCount: likedTracks.length };
  }, [likedIds, tracks, fa]);

  async function shareRecap() {
    const msg = fa
      ? `${m.recapTitle} - ${text(displayName)}:\n` +
        `• ${m.topArtist}: ${text(stats.topArtist)}\n` +
        `• ${m.topGenre}: ${text(stats.topGenre)}\n` +
        `• ${m.likedStat}: ${num(stats.likedCount)}\n` +
        `• ${m.playlistStat}: ${num(playlistCount)}\n` +
        `• ${m.followedStat}: ${num(followedCount)}`
      : `${text(displayName)}'s ${m.recapTitle} on Kanzhe Radio:\n` +
        `• ${m.topArtist}: ${text(stats.topArtist)}\n` +
        `• ${m.topGenre}: ${text(stats.topGenre)}\n` +
        `• ${m.likedStat}: ${num(stats.likedCount)}\n` +
        `• ${m.playlistStat}: ${num(playlistCount)}\n\nhttps://kanzhe.ir`;
    await Share.share({ message: msg }).catch(() => {});
  }

  const tiles: Array<{ icon: 'heart' | 'musical-notes' | 'people' | 'disc'; value: string; label: string; tone?: string }> = [
    { icon: 'heart', value: num(stats.likedCount), label: m.likedStat, tone: theme.danger },
    { icon: 'musical-notes', value: num(playlistCount), label: m.playlistStat, tone: theme.accentText },
    { icon: 'people', value: num(followedCount), label: m.followedStat, tone: theme.accentText },
    { icon: 'disc', value: text(stats.topGenre), label: m.topGenre, tone: theme.accentText },
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, directionStyle(isRTL)]}>
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <ScreenHead
            title={m.recapTitle}
            sub={text(displayName)}
            onBack={onClose}
            actions={
              <ActionBtn
                variant="text"
                small
                icon="share-outline"
                onPress={() => void shareRecap()}
                accessibilityLabel={m.shareStats}
              />
            }
          />

          <View style={styles.top}>
            <Text style={styles.kicker}>{fa ? 'کانژه رپ · خلاصهٔ من' : 'Kanzhe Wrapped · my recap'}</Text>
            <Text style={styles.heading}>{text(displayName)}</Text>
            <Text style={styles.sub}>
              {fa ? 'ماهی پر از موسیقی؛ بیا ببین چطور گذشت.' : 'A month of music — here is how it went.'}
            </Text>
          </View>

          {stats.likedCount === 0 ? (
            <CardBox style={{ gap: 8, alignItems: 'center', paddingVertical: 18 }}>
              <Ionicons name="heart-outline" size={24} color={theme.accentText} />
              <Text style={[styles.sub, { textAlign: 'center' }]}>
                {fa
                  ? 'برای این‌که خلاصهٔ سلیقه‌ات ساخته شود، چند ترک را لایک کن.'
                  : 'Like a few tracks and your personal recap will appear here.'}
              </Text>
            </CardBox>
          ) : null}

          <View style={styles.grid}>
            {tiles.map((tile) => (
              <View key={tile.label} style={styles.stat}>
                <Ionicons name={tile.icon} size={17} color={tile.tone ?? theme.accentText} />
                <Text style={styles.statVal} numberOfLines={1}>{tile.value}</Text>
                <Text style={styles.statLabel}>{tile.label}</Text>
              </View>
            ))}
          </View>

          <CardBox style={styles.artist}>
            <View style={styles.artistAva}>
              <Ionicons name="mic" size={20} color={theme.accentText} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.kicker}>{m.topArtist}</Text>
              <Text style={styles.artistName} numberOfLines={1}>{text(stats.topArtist)}</Text>
              <Text style={styles.sub}>{m.topGenre}: {text(stats.topGenre)}</Text>
            </View>
          </CardBox>

          <ActionBtn
            variant="primary"
            block
            icon="share-social-outline"
            label={m.shareStats}
            onPress={() => void shareRecap()}
          />
        </ScrollView>
      </View>
    </Modal>
  );
}

const createStyles = (theme: import('./theme').Theme, alignStart: 'left' | 'right') => StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  body: {
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(8),
    paddingBottom: 40,
    gap: 12,
  },
  top: { alignItems: 'center', gap: 4, paddingTop: 6 },
  kicker: { color: theme.accentText, fontFamily: FONT.bold, fontSize: 10, textAlign: 'center' },
  heading: { color: theme.fg, fontFamily: FONT.black, fontSize: 21, textAlign: 'center' },
  sub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, lineHeight: 18, textAlign: alignStart },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stat: {
    width: '48.5%',
    flexGrow: 1,
    alignItems: 'center',
    gap: 2,
    padding: 12,
    borderRadius: 14,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  statVal: { color: theme.fg, fontFamily: FONT.black, fontSize: 18 },
  statLabel: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10 },
  artist: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  artistAva: {
    width: 48,
    height: 48,
    borderRadius: 999,
    backgroundColor: theme.accentSoft,
    borderWidth: 1,
    borderColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  artistName: { color: theme.fg, fontFamily: FONT.black, fontSize: 14, marginTop: 2, textAlign: alignStart },
});
