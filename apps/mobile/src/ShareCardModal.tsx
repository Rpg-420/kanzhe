/**
 * Share Story Card modal — generates a lyric/track card preview and shares via OS Share sheet.
 */
import React, { useMemo, useState } from 'react';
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
import { accentFor } from '@jamiomusic/design-tokens';
import type { Track } from '@jamiomusic/core';
import { CoverArt } from './CoverArt';
import { directionStyle, useAppLang } from './i18n';
import { normalizePersian } from './persian';
import { COLOR_PALETTES, useAppTheme, type Theme } from './theme';

const CARD_THEME_LABELS = ['زمردی', 'غروب', 'نیلی', 'طلایی'] as const;

export function ShareCardModal({
  visible,
  track,
  coverUri,
  lyricLine,
  onClose,
}: {
  visible: boolean;
  track: Track;
  coverUri?: string;
  lyricLine?: string;
  onClose: () => void;
}) {
  const { theme } = useAppTheme();
  const { lang, isRTL, rowDir, alignStart, m } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
  const [themeIdx, setThemeIdx] = useState(0);
  // Card gradients come from the canonical palette tokens (accentSoft/card/bg)
  // instead of four hard-coded hex triples, so light/OLED mode stays legible.
  const cardThemes = useMemo<Array<{ label: string; colors: [string, string, string] }>>(
    () => CARD_THEME_LABELS.map((label, i) => {
      const pal = COLOR_PALETTES[i % COLOR_PALETTES.length] ?? COLOR_PALETTES[0]!;
      const resolved = accentFor(theme.mode, pal.id);
      return { label, colors: [resolved.accentSoft, theme.card, theme.bg] as [string, string, string] };
    }),
    [theme],
  );
  const palette = cardThemes[themeIdx] ?? cardThemes[0]!;

  async function handleShare() {
    const quote = lyricLine ? `\n«${normalizePersian(lyricLine)}»\n` : '\n';
    const message = `${normalizePersian(track.title)} — ${normalizePersian(track.artistName)}${quote}در Radio Kanzhe بشنو:\nkanzhe://track/${track.id}`;
    await Share.share({ message }).catch(() => {});
  }

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={[styles.backdrop, directionStyle(isRTL)]}>
        <View style={styles.sheet}>
          <View style={styles.topRow}>
            <Pressable
              onPress={onClose}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={m.close}
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="close" size={22} color={theme.fg} />
            </Pressable>
            <Text style={styles.sheetTitle}>
              {lang === 'fa' ? 'کارت استوری اشتراک‌گذاری' : 'Share Story Card'}
            </Text>
            <View style={{ width: 44 }} />
          </View>

          <LinearGradient colors={palette.colors} style={styles.card}>
            <View style={styles.cardHeader}>
              <CoverArt uri={coverUri} size={58} radius={10} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.trackTitle}>{normalizePersian(track.title)}</Text>
                <Text numberOfLines={1} style={styles.artist}>{normalizePersian(track.artistName)}</Text>
              </View>
            </View>
            <Text style={styles.quote}>
              {lyricLine
                ? `«${normalizePersian(lyricLine)}»`
                : `در حال گوش دادن به ${normalizePersian(track.title)}`}
            </Text>
            <View style={styles.brandRow}>
              <Ionicons name="musical-notes" size={14} color={theme.accent} />
              <Text style={styles.brandText}>Radio Kanzhe</Text>
            </View>
          </LinearGradient>

          <View style={styles.paletteRow}>
            {cardThemes.map((item, idx) => (
              <Pressable
                key={item.label}
                onPress={() => setThemeIdx(idx)}
                style={[styles.paletteChip, idx === themeIdx && styles.paletteChipOn]}
              >
                <Text style={[styles.paletteLabel, idx === themeIdx && { color: theme.onAccent }]}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <Pressable onPress={() => void handleShare()} style={styles.shareBtn} accessibilityRole="button">
            <Ionicons name="share-social-outline" size={18} color={theme.onAccent} />
            <Text style={styles.shareText}>
              {lang === 'fa' ? 'اشتراک‌گذاری لینک و متن' : 'Share track & lyric'}
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: theme.overlay,
    justifyContent: 'center',
    padding: 20,
  },
  sheet: {
    backgroundColor: theme.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 16,
    gap: 14,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sheetTitle: { color: theme.fg, fontSize: 15, fontFamily: FONT.black },
  card: {
    borderRadius: 18,
    padding: 18,
    gap: 16,
    borderWidth: 1,
    borderColor: theme.border,
  },
  cardHeader: { flexDirection: rowDir, alignItems: 'center', gap: 12 },
  trackTitle: { color: theme.fg, fontSize: 16, fontFamily: FONT.black, textAlign: alignStart },
  artist: { color: theme.accent, fontSize: 13, fontFamily: FONT.semi, textAlign: alignStart, marginTop: 2 },
  quote: { color: theme.fg, fontSize: 17, fontFamily: FONT.bold, lineHeight: 28, textAlign: 'center', paddingVertical: 8 },
  brandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  brandText: { color: theme.muted, fontSize: 12, fontFamily: FONT.bold },
  paletteRow: { flexDirection: rowDir, justifyContent: 'center', gap: 8 },
  paletteChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
  },
  paletteChipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  paletteLabel: { color: theme.muted, fontSize: 12, fontFamily: FONT.bold },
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
