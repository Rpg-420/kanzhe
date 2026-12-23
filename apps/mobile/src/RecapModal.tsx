/**
 * Listener Recap / Wrapped Modal — summarizes liked tracks, genres, top artists,
 * and allows sharing a styled summary card.
 */
import React, { useMemo } from 'react';
import {
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { FONT } from './ui/tokens';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from './ui/Icon';
import type { Track } from '@jamiomusic/core';
import { directionStyle, useAppLang } from './i18n';
import { useAppTheme, type Theme } from './theme';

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
  const { lang, isRTL, rowDir, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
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
    const topGenre = [...genreCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (lang === 'fa' ? 'پاپ' : 'Pop');
    return { topArtist, topGenre, likedCount: likedTracks.length };
  }, [likedIds, tracks, lang]);

  async function shareRecap() {
    const msg =
      lang === 'fa'
        ? `${m.recapTitle} - ${text(displayName)}:\n` +
          `• ${m.topArtist}: ${text(stats.topArtist)}\n` +
          `• ${m.topGenre}: ${text(stats.topGenre)}\n` +
          `• ${m.likedStat}: ${num(stats.likedCount)}\n` +
          `• ${m.playlistStat}: ${num(playlistCount)}`
        : `${text(displayName)}'s ${m.recapTitle} on Radio Kanzhe:\n` +
          `• ${m.topArtist}: ${text(stats.topArtist)}\n` +
          `• ${m.topGenre}: ${text(stats.topGenre)}\n` +
          `• ${m.likedStat}: ${num(stats.likedCount)}\n` +
          `• ${m.playlistStat}: ${num(playlistCount)}`;
    await Share.share({ message: msg }).catch(() => {});
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={[styles.backdrop, directionStyle(isRTL)]}>
        <LinearGradient colors={[theme.accentSoft, theme.card, theme.bg]} style={styles.card}>
          <View style={[styles.topRow, { flexDirection: rowDir }]}>
            <Pressable
              onPress={onClose}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={m.close}
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="close" size={22} color={theme.fg} />
            </Pressable>
            <Text style={styles.title}>{m.recapTitle}</Text>
            <View style={{ width: 44 }} />
          </View>

          <Text style={styles.subtitle}>{text(displayName)}</Text>
          {stats.likedCount === 0 && (
            <Text style={styles.subtitle}>
              {lang === 'fa'
                ? 'برای این‌که خلاصهٔ سلیقه‌ات ساخته شود، چند ترک را لایک کن.'
                : 'Like a few tracks and your personal recap will appear here.'}
            </Text>
          )}

          <View style={[styles.grid, { flexDirection: rowDir }]}>
            <View style={styles.statBox}>
              <Ionicons name="heart" size={20} color={theme.danger} />
              <Text style={styles.statVal}>{num(stats.likedCount)}</Text>
              <Text style={styles.statLabel}>{m.likedStat}</Text>
            </View>
            <View style={styles.statBox}>
              <Ionicons name="musical-notes" size={20} color={theme.accent} />
              <Text style={styles.statVal}>{num(playlistCount)}</Text>
              <Text style={styles.statLabel}>{m.playlistStat}</Text>
            </View>
            <View style={styles.statBox}>
              <Ionicons name="people" size={20} color={theme.warning} />
              <Text style={styles.statVal}>{num(followedCount)}</Text>
              <Text style={styles.statLabel}>{m.followedStat}</Text>
            </View>
            <View style={styles.statBox}>
              <Ionicons name="disc" size={20} color={theme.accent} />
              <Text numberOfLines={1} style={styles.statValSmall}>{text(stats.topGenre)}</Text>
              <Text style={styles.statLabel}>{m.topGenre}</Text>
            </View>
          </View>

          <View style={styles.heroArtist}>
            <Text style={styles.heroLabel}>{m.topArtist}</Text>
            <Text style={styles.heroName}>{text(stats.topArtist)}</Text>
          </View>

          <Pressable
            onPress={() => void shareRecap()}
            style={[styles.shareBtn, { flexDirection: rowDir }]}
            accessibilityRole="button"
          >
            <Ionicons name="share-social-outline" size={18} color={theme.onAccent} />
            <Text style={styles.shareText}>{m.shareStats}</Text>
          </Pressable>
        </LinearGradient>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'center', padding: 20 },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 18,
    gap: 16,
  },
  topRow: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: theme.fg, fontSize: 16, fontFamily: FONT.black },
  subtitle: { color: theme.accent, fontSize: 18, fontFamily: FONT.black, textAlign: 'center' },
  grid: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10 },
  statBox: {
    width: '48%',
    backgroundColor: theme.surfaceElevated,
    borderRadius: 14,
    padding: 12,
    alignItems: 'center',
    gap: 4,
  },
  statVal: { color: theme.fg, fontSize: 20, fontFamily: FONT.black },
  statValSmall: { color: theme.fg, fontSize: 15, fontFamily: FONT.black },
  statLabel: { color: theme.muted, fontSize: 11 },
  heroArtist: {
    backgroundColor: theme.accentSoft,
    borderRadius: 14,
    padding: 14,
    alignItems: 'center',
    gap: 4,
  },
  heroLabel: { color: theme.accent, fontSize: 12, fontFamily: FONT.bold },
  heroName: { color: theme.fg, fontSize: 19, fontFamily: FONT.black },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: theme.accent,
    paddingVertical: 13,
    borderRadius: 12,
  },
  shareText: { color: theme.onAccent, fontSize: 14, fontFamily: FONT.black },
});
