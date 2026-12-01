/**
 * Listening dashboard — what the person actually played, drawn from `PlayEvent`.
 *
 * The profile had three counters and a share card; the play history was already
 * being recorded but never read back. This is the read-back: minutes, plays,
 * the hours of the day the account listens, and who occupied those hours.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiUrl } from '../config';
import { authHeader } from '../api';
import { directionStyle, useAppLang } from '../i18n';
import { useAppTheme, type Theme } from '../theme';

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

  useEffect(() => {
    if (!visible || !token) return;
    let active = true;
    setLoading(true);
    void fetch(apiUrl(`/api/v1/me/stats?days=${days}`), { headers: { ...authHeader(token) } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Stats | null) => { if (active) setStats(data); })
      .catch(() => {})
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
          <Pressable onPress={onClose} hitSlop={12} style={styles.iconBtn}>
            <Ionicons name="chevron-down" size={22} color={theme.fg} />
          </Pressable>
          <Text style={[styles.headerTitle, { textAlign: 'center' }]}>
            {fa ? 'آمار شنیداری من' : 'My listening'}
          </Text>
          <Pressable onPress={onOpenRecap} hitSlop={12} style={styles.iconBtn}>
            <Ionicons name="share-outline" size={20} color={theme.fg} />
          </Pressable>
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={[styles.chipRow, { flexDirection: rowDir }]}>
            {WINDOWS.map((w) => (
              <Pressable
                key={w}
                onPress={() => setDays(w)}
                style={[styles.chip, days === w && { backgroundColor: theme.accent, borderColor: theme.accent }]}
              >
                <Text style={[styles.chipText, days === w && { color: theme.onAccent }]}>
                  {num(w)} {fa ? 'روز' : 'days'}
                </Text>
              </Pressable>
            ))}
          </View>

          {loading && !stats ? (
            <ActivityIndicator color={theme.accent} style={{ marginTop: 40 }} />
          ) : !stats || stats.plays === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="stats-chart-outline" size={30} color={theme.muted} />
              <Text style={styles.emptyText}>
                {fa ? 'هنوز چیزی در این بازه گوش نداده‌ای' : 'Nothing played in this window yet'}
              </Text>
            </View>
          ) : (
            <>
              <View style={[styles.kpiRow, { flexDirection: rowDir }]}>
                <View style={styles.kpi}>
                  <Text style={styles.kpiValue}>{num(stats.minutes)}</Text>
                  <Text style={styles.kpiLabel}>{fa ? 'دقیقه' : 'minutes'}</Text>
                </View>
                <View style={styles.kpi}>
                  <Text style={styles.kpiValue}>{num(stats.plays)}</Text>
                  <Text style={styles.kpiLabel}>{fa ? 'پخش' : 'plays'}</Text>
                </View>
                <View style={styles.kpi}>
                  <Text style={styles.kpiValue}>{num(stats.uniqueArtists)}</Text>
                  <Text style={styles.kpiLabel}>{fa ? 'هنرمند' : 'artists'}</Text>
                </View>
              </View>

              <Text style={[styles.sectionTitle, { textAlign: alignStart }]}>
                {fa ? 'ساعت‌های گوش دادن' : 'When you listen'}
              </Text>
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
                <Text style={styles.hourLabel}>{fa ? '۰' : '0'}</Text>
                <Text style={styles.hourLabel}>{num(6)}</Text>
                <Text style={styles.hourLabel}>{num(12)}</Text>
                <Text style={styles.hourLabel}>{num(18)}</Text>
                <Text style={styles.hourLabel}>{num(23)}</Text>
              </View>

              <Text style={[styles.sectionTitle, { textAlign: alignStart }]}>
                {fa ? 'روزهای اخیر' : 'Recent days'}
              </Text>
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

              <Text style={[styles.sectionTitle, { textAlign: alignStart }]}>
                {fa ? 'بیشترین هنرمندان' : 'Top artists'}
              </Text>
              <View style={{ gap: 8 }}>
                {stats.topArtists.map((artist, index) => (
                  <View key={artist.name} style={[styles.artistRow, { flexDirection: rowDir }]}>
                    <Text style={styles.rank}>{num(index + 1)}</Text>
                    <View style={{ flex: 1, minWidth: 0 }}>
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
    header: { alignItems: 'center', paddingHorizontal: 8, paddingTop: 18, paddingBottom: 6 },
    headerTitle: { flex: 1, color: theme.fg, fontSize: 14, fontWeight: '700' },
    iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    body: { paddingHorizontal: 16, paddingBottom: 48, gap: 14 },
    chipRow: { gap: 8 },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: theme.border,
    },
    chipText: { color: theme.fg, fontSize: 12, fontWeight: '600' },
    kpiRow: { gap: 10 },
    kpi: {
      flex: 1,
      backgroundColor: theme.surfaceElevated,
      borderRadius: 14,
      paddingVertical: 14,
      alignItems: 'center',
      gap: 2,
    },
    kpiValue: { color: theme.fg, fontSize: 22, fontWeight: '800' },
    kpiLabel: { color: theme.muted, fontSize: 11 },
    sectionTitle: { color: theme.fg, fontSize: 14, fontWeight: '700', marginTop: 6 },
    hourChart: { alignItems: 'flex-end', height: 72, gap: 2 },
    hourCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    hourBar: { width: '70%', borderRadius: 2 },
    hourLabels: { justifyContent: 'space-between', paddingHorizontal: 2 },
    hourLabel: { color: theme.muted, fontSize: 10 },
    dayChart: { alignItems: 'flex-end', height: 52, gap: 3 },
    dayCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    dayBar: { width: '70%', borderRadius: 2 },
    artistRow: { alignItems: 'center', gap: 10 },
    rank: { color: theme.muted, fontSize: 12, width: 16, textAlign: 'center' },
    artistName: { color: theme.fg, fontSize: 13, fontWeight: '700' },
    artistMeta: { color: theme.muted, fontSize: 11 },
    meterTrack: { width: 54, height: 5, borderRadius: 3, backgroundColor: theme.border, overflow: 'hidden' },
    meterFill: { height: 5, borderRadius: 3, backgroundColor: theme.accent },
    empty: { alignItems: 'center', gap: 8, paddingVertical: 60 },
    emptyText: { color: theme.muted, fontSize: 12 },
  });
