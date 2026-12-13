/**
 * Listening dashboard — what the person actually played, drawn from `PlayEvent`.
 *
 * Editorial Utility: a filter strip for the window, three KPI tiles, then one
 * section per shape of the data (hours, days, artists) — every section labelled,
 * every bar on the same accent, every rank row on the same 48px rhythm.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiUrl } from '../config';
import { authHeader } from '../api';
import { directionStyle, useAppLang } from '../i18n';
import { TOUCH_TARGET, useAppTheme, type Theme } from '../theme';
import { EmptyState, SectionHeader, Skeleton, StatTile, typeStyle } from '../ui';
import { FONT, GUTTER, LINE, RADIUS, SPACE, TYPE, safeTopInset } from '../ui/tokens';

interface Stats {
  windowDays: number;
  plays: number;
  minutes: number;
  uniqueTracks: number;
  uniqueArtists: number;
  topArtists: Array<{ name: string; plays: number; minutes: number }>;
  byHour: number[];
  byDay: Array<{ date: string; plays: number }>;
}

export interface ListeningStatsModalProps {
  visible: boolean;
  onClose: () => void;
  token: string | null;
  onOpenRecap: () => void;
}

const WINDOWS = [7, 30, 90] as const;

export function ListeningStatsModal({ visible, onClose, token, onOpenRecap }: ListeningStatsModalProps) {
  const { lang, isRTL, rowDir, alignStart, num } = useAppLang();
  const { theme } = useAppTheme();
  const fa = lang === 'fa';
  const [days, setDays] = useState<number>(30);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (!visible || !token) return;
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    void fetch(apiUrl(`/api/v1/me/stats?days=${days}`), { headers: { ...authHeader(token) } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Stats | null) => {
        if (!active) return;
        if (!data) setLoadFailed(true);
        else setStats(data);
      })
      .catch(() => { if (active) setLoadFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [visible, token, days]);

  const styles = useMemo(() => createStyles(theme), [theme]);
  const hourMax = Math.max(1, ...(stats?.byHour ?? [1]));
  const dayMax = Math.max(1, ...(stats?.byDay ?? []).map((d) => d.plays));

  const peakHour = stats ? stats.byHour.indexOf(hourMax) : -1;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, directionStyle(isRTL)]}>
        <View style={[styles.header, { flexDirection: rowDir }]}>
          <Pressable
            onPress={onClose}
            hitSlop={12}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel={fa ? 'بستن' : 'Close'}
          >
            <Ionicons name="chevron-down" size={22} color={theme.fg} />
          </Pressable>
          <Text style={[styles.headerTitle, { textAlign: 'center' }]}>
            {fa ? 'آمار شنیداری من' : 'My listening'}
          </Text>
          <Pressable
            onPress={onOpenRecap}
            hitSlop={12}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel={fa ? 'اشتراک گلاس‌نوت' : 'Share recap'}
          >
            <Ionicons name="share-outline" size={20} color={theme.fg} />
          </Pressable>
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          {/* Time window filter — always visible above the data. */}
          <View style={[styles.chipRow, { flexDirection: rowDir }]}>
            {WINDOWS.map((w) => {
              const active = days === w;
              return (
                <Pressable
                  key={w}
                  onPress={() => setDays(w)}
                  accessibilityRole="radio"
                  accessibilityLabel={`${num(w)} ${fa ? 'روز' : 'days'}`}
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.chip,
                    active && { backgroundColor: theme.accent, borderColor: theme.accent },
                  ]}
                >
                  <Text style={[styles.chipText, active && { color: theme.onAccent }]}>
                    {num(w)} {fa ? 'روز' : 'days'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {loading && !stats ? (
            <View style={{ gap: SPACE.md }}>
              <View style={{ flexDirection: rowDir, gap: SPACE.sm }}>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} height={72} width="30%" radius={RADIUS.md} />
                ))}
              </View>
              <Skeleton height={72} width="100%" radius={RADIUS.sm} />
              <Skeleton height={52} width="100%" radius={RADIUS.sm} />
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} height={40} width="100%" radius={RADIUS.sm} />
              ))}
            </View>
          ) : loadFailed ? (
            <EmptyState
              icon="cloud-offline-outline"
              title={fa ? 'خطا در دریافت آمار از سرور' : 'Could not load stats from server'}
              hint={fa ? 'اتصال شبکه را بررسی کنید و دوباره تلاش کنید.' : 'Check your network and try again.'}
            />
          ) : !stats || stats.plays === 0 ? (
            <EmptyState
              icon="stats-chart-outline"
              title={fa ? 'هنوز چیزی در این بازه گوش نداده‌ای' : 'Nothing played in this window yet'}
              hint={fa ? 'با پخش آهنگ‌ها، این نمودارها شکل می‌گیرند.' : 'Play a few tracks and these charts fill in.'}
            />
          ) : (
            <>
              <View style={[styles.kpiRow, { flexDirection: rowDir }]}>
                <StatTile value={num(stats.minutes)} label={fa ? 'دقیقه' : 'minutes'} icon="time-outline" />
                <StatTile value={num(stats.plays)} label={fa ? 'پخش' : 'plays'} icon="play" />
                <StatTile value={num(stats.uniqueArtists)} label={fa ? 'هنرمند' : 'artists'} icon="people-outline" />
              </View>

              <SectionHeader title={fa ? 'ساعت‌های گوش دادن' : 'When you listen'} icon="time-outline" />
              <View style={[styles.hourChart, { flexDirection: rowDir }]}>
                {stats.byHour.map((value, hour) => (
                  <View key={hour} style={styles.hourCol}>
                    <View
                      style={[
                        styles.hourBar,
                        {
                          height: Math.max(3, Math.round((value / hourMax) * 68)),
                          backgroundColor: value > 0 ? (hour === peakHour ? theme.accent : `${theme.accent}88`) : theme.border,
                        },
                      ]}
                    />
                  </View>
                ))}
              </View>
              <View style={[styles.hourLabels, { flexDirection: rowDir }]}>
                <Text style={styles.hourLabel}>{num(0)}</Text>
                <Text style={styles.hourLabel}>{num(6)}</Text>
                <Text style={styles.hourLabel}>{num(12)}</Text>
                <Text style={styles.hourLabel}>{num(18)}</Text>
                <Text style={styles.hourLabel}>{num(23)}</Text>
              </View>
              {peakHour >= 0 ? (
                <Text style={[styles.peakNote, { textAlign: alignStart }]}>
                  {fa
                    ? `اوج شنیدن: ساعت ${num(peakHour)}`
                    : `Peak hour: ${String(peakHour).padStart(2, '0')}:00`}
                </Text>
              ) : null}

              <SectionHeader title={fa ? 'روزهای اخیر' : 'Recent days'} icon="calendar-outline" />
              <View style={[styles.dayChart, { flexDirection: rowDir }]}>
                {stats.byDay.slice(-14).map((day) => (
                  <View key={day.date} style={styles.dayCol}>
                    <View
                      style={[
                        styles.dayBar,
                        { height: Math.max(3, Math.round((day.plays / dayMax) * 48)), backgroundColor: theme.accent },
                      ]}
                    />
                  </View>
                ))}
              </View>

              <SectionHeader title={fa ? 'بیشترین هنرمندان' : 'Top artists'} icon="mic-outline" />
              <View style={styles.group}>
                {stats.topArtists.map((artist, index) => (
                  <View key={artist.name} style={[styles.artistRow, { flexDirection: rowDir }]}>
                    <Text style={styles.rank}>{num(index + 1)}</Text>
                    <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
                      <Text numberOfLines={1} style={[styles.artistName, { textAlign: alignStart }]}>
                        {artist.name}
                      </Text>
                      <Text style={[styles.artistMeta, { textAlign: alignStart }]}>
                        {num(artist.plays)} {fa ? 'پخش' : 'plays'} · {num(artist.minutes)} {fa ? 'دقیقه' : 'min'}
                      </Text>
                    </View>
                    <View style={styles.meterTrack}>
                      <View
                        style={[
                          styles.meterFill,
                          { width: `${Math.round((artist.plays / (stats.topArtists[0]?.plays || 1)) * 100)}%` },
                        ]}
                      />
                    </View>
                  </View>
                ))}
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg },
    header: {
      alignItems: 'center',
      paddingHorizontal: SPACE.sm,
      paddingTop: safeTopInset(SPACE.sm),
      paddingBottom: SPACE.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    headerTitle: { flex: 1, ...typeStyle(TYPE.bodyStrong), color: theme.fg, fontFamily: FONT.bold },
    iconBtn: {
      width: TOUCH_TARGET,
      height: TOUCH_TARGET,
      borderRadius: RADIUS.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    body: { paddingHorizontal: GUTTER, paddingBottom: SPACE.xxxl, gap: SPACE.md, paddingTop: SPACE.md },
    chipRow: { gap: SPACE.xs },
    chip: {
      minHeight: 40,
      justifyContent: 'center',
      paddingHorizontal: SPACE.lg,
      paddingVertical: SPACE.sm,
      borderRadius: RADIUS.pill,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.card,
    },
    chipText: { ...typeStyle(TYPE.micro), color: theme.fg },
    kpiRow: { gap: SPACE.sm },
    sectionTitle: { ...typeStyle(TYPE.heading), color: theme.fg },
    group: { gap: SPACE.xxs },
    hourChart: { alignItems: 'flex-end', height: 72, gap: SPACE.xxs },
    hourCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    hourBar: { width: '70%', borderRadius: 3 },
    hourLabels: { justifyContent: 'space-between', paddingHorizontal: SPACE.xxs },
    hourLabel: { ...typeStyle(TYPE.micro), color: theme.muted, lineHeight: TYPE.micro.fontSize * LINE.snug },
    peakNote: { ...typeStyle(TYPE.caption), color: theme.muted, marginTop: -SPACE.xs },
    dayChart: { alignItems: 'flex-end', height: 52, gap: SPACE.xxs },
    dayCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    dayBar: { width: '70%', borderRadius: 3 },
    artistRow: {
      alignItems: 'center',
      gap: SPACE.sm,
      minHeight: 48,
      paddingVertical: SPACE.xxs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    rank: { ...typeStyle(TYPE.mono), color: theme.muted, width: 20, textAlign: 'center' },
    artistName: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
    artistMeta: { ...typeStyle(TYPE.caption), color: theme.muted },
    meterTrack: { width: 54, height: 5, borderRadius: 3, backgroundColor: theme.border, overflow: 'hidden' },
    meterFill: { height: 5, borderRadius: 3, backgroundColor: theme.accent },
  });
