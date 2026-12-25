/**
 * Listening dashboard — what the person actually played, drawn from `PlayEvent`.
 * Prototype: ScreenHead + chips + 3 KPI tiles + chart cards + ranked artist rows.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '../ui/Icon';
import { apiUrl } from '../config';
import { authHeader } from '../api';
import { directionStyle, useAppLang } from '../i18n';
import { useAppTheme, type Theme } from '../theme';
import { EmptyState, Skeleton } from '../ui';
import { FONT, GUTTER, safeTopInset } from '../ui/tokens';
import { CardBox, FilterChip, ScreenHead } from '../ui/proto';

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
  const { lang, isRTL, alignStart, num } = useAppLang();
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

  const styles = useMemo(() => createStyles(theme, alignStart), [theme, alignStart]);
  const hourMax = Math.max(1, ...(stats?.byHour ?? [1]));
  const dayMax = Math.max(1, ...(stats?.byDay ?? []).map((d) => d.plays));
  const peakHour = stats ? stats.byHour.indexOf(hourMax) : -1;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, directionStyle(isRTL)]}>
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <ScreenHead
            title={fa ? 'آمار شنیداری من' : 'My listening'}
            sub={fa ? 'چه گوش دادی، کِی و چقدر' : 'What you played, when and how much'}
            onBack={onClose}
            actions={
              <FilterChip label={fa ? 'خلاصه' : 'Recap'} icon="sparkles-outline" onPress={onOpenRecap} />
            }
          />

          <View style={styles.chipRow}>
            {WINDOWS.map((w) => (
              <FilterChip
                key={w}
                label={`${num(w)} ${fa ? 'روز' : 'days'}`}
                active={days === w}
                onPress={() => setDays(w)}
              />
            ))}
          </View>

          {loading && !stats ? (
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {[0, 1, 2].map((i) => (
                  <View key={i} style={{ flex: 1 }}>
                    <Skeleton height={74} width="100%" radius={14} />
                  </View>
                ))}
              </View>
              <Skeleton height={130} width="100%" radius={14} />
              <Skeleton height={96} width="100%" radius={14} />
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} height={44} width="100%" radius={12} />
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
              <View style={styles.kpiRow}>
                {[
                  { value: num(stats.minutes), label: fa ? 'دقیقه' : 'minutes', icon: 'time-outline' as const },
                  { value: num(stats.plays), label: fa ? 'پخش' : 'plays', icon: 'play' as const },
                  { value: num(stats.uniqueArtists), label: fa ? 'هنرمند' : 'artists', icon: 'people-outline' as const },
                ].map((kpi) => (
                  <View key={kpi.label} style={styles.kpi}>
                    <Ionicons name={kpi.icon} size={15} color={theme.accentText} />
                    <Text style={styles.kpiVal}>{kpi.value}</Text>
                    <Text style={styles.kpiLabel}>{kpi.label}</Text>
                  </View>
                ))}
              </View>

              <CardBox style={{ gap: 10 }}>
                <View style={styles.cardHead}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="time-outline" size={14} color={theme.accentText} />
                    <Text style={styles.cardTitle}>{fa ? 'ساعت‌های گوش دادن' : 'When you listen'}</Text>
                  </View>
                  {peakHour >= 0 ? (
                    <Text style={styles.cardMeta}>
                      {fa ? `اوج: ساعت ${num(peakHour)}` : `Peak: ${String(peakHour).padStart(2, '0')}:00`}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.hourChart}>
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
                <View style={styles.hourLabels}>
                  <Text style={styles.hourLabel}>{num(0)}</Text>
                  <Text style={styles.hourLabel}>{num(6)}</Text>
                  <Text style={styles.hourLabel}>{num(12)}</Text>
                  <Text style={styles.hourLabel}>{num(18)}</Text>
                  <Text style={styles.hourLabel}>{num(23)}</Text>
                </View>
              </CardBox>

              <CardBox style={{ gap: 10 }}>
                <View style={styles.cardHead}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="calendar-outline" size={14} color={theme.accentText} />
                    <Text style={styles.cardTitle}>{fa ? 'روزهای اخیر' : 'Recent days'}</Text>
                  </View>
                </View>
                <View style={styles.dayChart}>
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
              </CardBox>

              <View style={styles.cardHead}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="mic-outline" size={14} color={theme.accentText} />
                  <Text style={styles.cardTitle}>{fa ? 'بیشترین هنرمندان' : 'Top artists'}</Text>
                </View>
              </View>
              <CardBox padded={false} style={{ paddingHorizontal: 12, paddingVertical: 4 }}>
                {stats.topArtists.map((artist, index) => (
                  <View
                    key={artist.name}
                    style={[styles.artistRow, index === stats.topArtists.length - 1 && { borderBottomWidth: 0 }]}
                  >
                    <Text style={styles.rank}>{num(index + 1)}</Text>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={styles.artistName}>{artist.name}</Text>
                      <Text style={styles.artistMeta}>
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
              </CardBox>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme, alignStart: 'left' | 'right') =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg },
    body: {
      paddingHorizontal: GUTTER,
      paddingTop: safeTopInset(8),
      paddingBottom: 40,
      gap: 12,
    },
    chipRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
    kpiRow: { flexDirection: 'row', gap: 8 },
    kpi: {
      flex: 1,
      alignItems: 'center',
      gap: 2,
      paddingVertical: 11,
      paddingHorizontal: 6,
      borderRadius: 14,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
    },
    kpiVal: { color: theme.fg, fontFamily: FONT.black, fontSize: 17, fontVariant: ['tabular-nums'] },
    kpiLabel: { color: theme.muted, fontFamily: FONT.regular, fontSize: 9.5 },
    cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    cardTitle: { color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart },
    cardMeta: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10 },
    hourChart: { flexDirection: 'row', alignItems: 'flex-end', height: 70, gap: 2 },
    hourCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    hourBar: { width: '72%', borderRadius: 3 },
    hourLabels: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 2 },
    hourLabel: { color: theme.muted, fontFamily: FONT.regular, fontSize: 9.5 },
    dayChart: { flexDirection: 'row', alignItems: 'flex-end', height: 50, gap: 3 },
    dayCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    dayBar: { width: '72%', borderRadius: 3 },
    artistRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      minHeight: 48,
      paddingVertical: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    rank: { color: theme.muted, fontFamily: FONT.semi, fontSize: 11, width: 20, textAlign: 'center' },
    artistName: { color: theme.fg, fontFamily: FONT.semi, fontSize: 12, textAlign: alignStart },
    artistMeta: { color: theme.muted, fontFamily: FONT.regular, fontSize: 9.5, textAlign: alignStart, marginTop: 1 },
    meterTrack: { width: 50, height: 5, borderRadius: 3, backgroundColor: theme.border, overflow: 'hidden' },
    meterFill: { height: 5, borderRadius: 3, backgroundColor: theme.accent },
  });
