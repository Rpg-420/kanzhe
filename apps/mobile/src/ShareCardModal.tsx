/**
 * Share Story Card modal — prototype `.share-card` preview (brand row, large art,
 * meta, dashed lyric quote, 4 palette options) and OS share sheet handoff.
 */
import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from './ui/Icon';
import { accentFor } from '@kanzhe/design-tokens';
import type { Track } from '@kanzhe/core';
import { CoverArt } from './CoverArt';
import { directionStyle, useAppLang } from './i18n';
import { normalizePersian } from './persian';
import { COLOR_PALETTES, useAppTheme, type Theme } from './theme';
import { FONT } from './ui/tokens';
import {
  copyText,
  openShareTarget,
  shareTrack,
  telegramShareUrl,
  trackShareMessage,
  trackWebUrl,
  whatsappShareUrl,
} from './share';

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
  const { lang, isRTL, alignStart, m } = useAppLang();
  const { width } = useWindowDimensions();
  const fa = lang === 'fa';
  const [themeIdx, setThemeIdx] = useState(0);
  const styles = useMemo(() => createStyles(theme, alignStart), [theme, alignStart]);

  // Card gradients come from the canonical palette tokens (accentSoft/card/bg)
  // instead of four hard-coded hex triples, so light/OLED mode stays legible.
  const cardThemes = useMemo<Array<{ label: string; dot: string; colors: [string, string, string] }>>(
    () => CARD_THEME_LABELS.map((label, i) => {
      const pal = COLOR_PALETTES[i % COLOR_PALETTES.length] ?? COLOR_PALETTES[0]!;
      const resolved = accentFor(theme.mode, pal.id);
      return { label, dot: pal.accent, colors: [resolved.accentSoft, theme.card, theme.bg] as [string, string, string] };
    }),
    [theme],
  );
  const palette = cardThemes[themeIdx] ?? cardThemes[0]!;
  const artSize = Math.min(width - 104, 230);
  const artHeight = Math.round(artSize * 0.82);
  const brand = fa ? 'رادیو کانژه' : 'Kanzhe Radio';

  const [copied, setCopied] = useState(false);

  function shareMessage(): string {
    return trackShareMessage(track, { lyric: lyricLine, fa });
  }

  async function handleShare() {
    await shareTrack(track, { lyric: lyricLine, fa });
  }

  async function handleCopy() {
    const ok = await copyText(trackWebUrl(track));
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleWhatsApp() {
    const ok = await openShareTarget(whatsappShareUrl(shareMessage()));
    if (!ok) await handleShare();
  }

  async function handleTelegram() {
    const ok = await openShareTarget(telegramShareUrl(trackWebUrl(track), shareMessage()));
    if (!ok) await handleShare();
  }

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={[styles.backdrop, directionStyle(isRTL)]}>
        <View style={styles.sheet}>
          <View style={styles.topRow}>
            <Text style={styles.sheetTitle}>{fa ? 'کارت استوری' : 'Story card'}</Text>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={m.close}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={19} color={theme.fg} />
            </Pressable>
          </View>

          <LinearGradient colors={palette.colors} style={styles.card}>
            <View style={styles.brandRow}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <Ionicons name="musical-notes" size={13} color={theme.accentText} />
                <Text style={styles.brandText}>{brand}</Text>
              </View>
              <Text style={styles.brandMeta}>{palette.label}</Text>
            </View>
            <View style={[styles.artWrap, { width: '100%', height: artHeight }]}>
              <CoverArt uri={coverUri ?? track.coverUrl ?? null} size={Math.min(width - 104, artSize)} radius={15} />
            </View>
            <View>
              <Text numberOfLines={1} style={styles.trackTitle}>{normalizePersian(track.title)}</Text>
              <Text numberOfLines={1} style={styles.artist}>{normalizePersian(track.artistName)}</Text>
            </View>
            <Text style={styles.quote} numberOfLines={3}>
              {lyricLine
                ? `«${normalizePersian(lyricLine)}»`
                : fa
                  ? `در حال گوش دادن به «${normalizePersian(track.title)}»`
                  : `Listening to “${normalizePersian(track.title)}”`}
            </Text>
          </LinearGradient>

          <View style={styles.optRow}>
            {cardThemes.map((item, idx) => {
              const on = idx === themeIdx;
              return (
                <Pressable
                  key={item.label}
                  onPress={() => setThemeIdx(idx)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={item.label}
                  style={[styles.opt, on && styles.optOn]}
                >
                  <View style={[styles.optDot, { backgroundColor: item.dot }]} />
                  <Text style={[styles.optLabel, on && { color: theme.accentText }]} numberOfLines={1}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={() => void handleShare()}
            accessibilityRole="button"
            accessibilityLabel={fa ? 'اشتراک‌گذاری لینک و متن' : 'Share track & lyric'}
            style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.88 }]}
          >
            <Ionicons name="share-social-outline" size={18} color={theme.bg} />
            <Text style={styles.primaryBtnText}>{fa ? 'اشتراک‌گذاری لینک و متن' : 'Share track & lyric'}</Text>
          </Pressable>

          <View style={styles.shareRow}>
            <Pressable
              onPress={() => void handleCopy()}
              accessibilityRole="button"
              accessibilityLabel={copied ? m.linkCopied : m.copyLink}
              style={({ pressed }) => [styles.shareChip, copied && { borderColor: theme.accent }, pressed && { opacity: 0.85 }]}
            >
              <Ionicons name={copied ? 'checkmark-outline' : 'link-outline'} size={17} color={copied ? theme.accentText : theme.fg} />
              <Text style={[styles.shareChipText, copied && { color: theme.accentText }]} numberOfLines={1}>
                {copied ? m.linkCopied : m.copyLink}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => void handleWhatsApp()}
              accessibilityRole="button"
              accessibilityLabel={m.shareViaWhatsApp}
              style={({ pressed }) => [styles.shareChip, pressed && { opacity: 0.85 }]}
            >
              <Ionicons name="logo-whatsapp" size={17} color={theme.fg} />
              <Text style={styles.shareChipText} numberOfLines={1}>{m.shareViaWhatsApp}</Text>
            </Pressable>
            <Pressable
              onPress={() => void handleTelegram()}
              accessibilityRole="button"
              accessibilityLabel={m.shareViaTelegram}
              style={({ pressed }) => [styles.shareChip, pressed && { opacity: 0.85 }]}
            >
              <Ionicons name="paper-plane-outline" size={17} color={theme.fg} />
              <Text style={styles.shareChipText} numberOfLines={1}>{m.shareViaTelegram}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme, alignStart: 'left' | 'right') => StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: theme.overlay,
    justifyContent: 'center',
    padding: 18,
  },
  sheet: {
    backgroundColor: theme.card,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 14,
    gap: 12,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sheetTitle: { color: theme.fg, fontSize: 14, fontFamily: FONT.black },
  closeBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 999, borderWidth: 1, borderColor: theme.border },
  card: {
    borderRadius: 20,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: theme.border,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  brandText: { color: theme.muted, fontSize: 10, fontFamily: FONT.bold },
  brandMeta: { color: theme.muted, fontSize: 10, fontFamily: FONT.regular },
  artWrap: { borderRadius: 15, overflow: 'hidden', borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center' },
  trackTitle: { color: theme.fg, fontSize: 16, fontFamily: FONT.black, textAlign: alignStart },
  artist: { color: theme.muted, fontSize: 11, fontFamily: FONT.regular, textAlign: alignStart, marginTop: 2 },
  quote: {
    color: theme.muted,
    fontSize: 11,
    fontFamily: FONT.regular,
    lineHeight: 20,
    textAlign: 'center',
    paddingTop: 6,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderTopColor: theme.border,
  },
  primaryBtn: {
    minHeight: 46,
    borderRadius: 999,
    backgroundColor: theme.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  primaryBtnText: { color: theme.bg, fontSize: 13, fontFamily: FONT.bold },
  shareRow: { flexDirection: 'row', gap: 8 },
  shareChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  shareChipText: { color: theme.fg, fontSize: 11, fontFamily: FONT.bold, textAlign: 'center' },
  optRow: { flexDirection: 'row', gap: 6 },
  opt: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  optOn: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  optDot: { width: 14, height: 14, borderRadius: 999 },
  optLabel: { color: theme.fg, fontSize: 9.5, fontFamily: FONT.semi },
});
