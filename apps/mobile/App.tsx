/**
 * Jamio Music mobile — real playback via expo-av from the same API.
 *
 * Set EXPO_PUBLIC_API_URL (e.g. http://<LAN-IP>:4001) and run `npm run start`.
 * There is no baked-in server address: if the env var is missing the app says so.
 * The session token is kept in the OS keychain (expo-secure-store), so closing
 * the app no longer logs the listener out.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Audio } from 'expo-av';
import * as SecureStore from 'expo-secure-store';
import { formatDuration, type Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl, isConfigured, STORAGE_KEYS } from './src/config';

interface Me {
  displayName: string;
  email?: string;
}

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [current, setCurrent] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const soundRef = useRef<Audio.Sound | null>(null);
  const currentRef = useRef<Track | null>(null);
  const tracksRef = useRef<Track[]>([]);
  useEffect(() => { currentRef.current = current; }, [current]);
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);

  const authHeaders = useCallback(
    (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token],
  );

  useEffect(() => {
    Audio.setAudioModeAsync({ playsInSilentModeIOS: true, interruptionModeAndroid: 1, staysActiveInBackground: true }).catch(() => {});
    return () => { soundRef.current?.unloadAsync().catch(() => {}); };
  }, []);

  // Restore the session from the keychain and validate it against the API: a
  // stale token used to show a logged-in shell whose every call returned 401.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await SecureStore.getItemAsync(STORAGE_KEYS.token).catch(() => null);
        if (!saved || !isConfigured) return;
        const res = await fetch(apiUrl('/api/v1/auth/me'), { headers: { Authorization: `Bearer ${saved}` } });
        if (cancelled) return;
        if (!res.ok) {
          await SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
          return;
        }
        const data = (await res.json().catch(() => ({}))) as { user?: Me };
        if (cancelled) return;
        setToken(saved);
        setMe(data.user ?? null);
      } catch {
        /* keychain unavailable — stay logged out */
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const loadTracks = useCallback(async () => {
    if (!isConfigured) return;
    const res = await fetch(apiUrl('/api/v1/tracks'));
    const data = await res.json();
    setTracks(data.tracks ?? []);
  }, []);

  useEffect(() => { if (token) loadTracks().catch(() => setMsg('بارگذاری کاتالوگ نشد')); }, [token, loadTracks]);

  async function play(t: Track) {
    if (!isConfigured) return;
    try {
      if (soundRef.current) { await soundRef.current.unloadAsync(); soundRef.current = null; }
      const { sound } = await Audio.Sound.createAsync(
        { uri: absoluteUrl(t.streamUrl) },
        { shouldPlay: true, progressUpdateIntervalMillis: 500 },
      );
      soundRef.current = sound;
      setCurrent(t);
      setPlaying(true);
      setPositionMs(0);
      setDurationMs(Math.max(0, (t.duration ?? 0) * 1000));
      sound.setOnPlaybackStatusUpdate((st) => {
        if (!st.isLoaded) return;
        setPositionMs(st.positionMillis ?? 0);
        if (st.durationMillis) setDurationMs(st.durationMillis);
        setPlaying(Boolean(st.isPlaying));
        if (st.didJustFinish) void playNext(true);
      });
      // Only a successfully created sound counts as a listen.
      fetch(apiUrl(`/api/v1/tracks/${t.id}/plays`), { method: 'POST', headers: authHeaders() }).catch(() => {});
    } catch {
      setPlaying(false);
      setMsg('این استریم پخش نشد');
    }
  }

  // Reads refs, not the captured render state — fixes the stale-closure skip.
  async function playNext(auto = false) {
    const list = tracksRef.current;
    const cur = currentRef.current;
    if (!cur || list.length === 0) return;
    const idx = list.findIndex((t) => t.id === cur.id);
    const next = list[(idx + 1) % list.length];
    if (!next) return;
    if (auto && idx === list.length - 1) {
      // End of the queue on auto-advance: stop instead of silently looping.
      setPlaying(false);
      return;
    }
    await play(next);
  }

  async function playPrev() {
    const list = tracksRef.current;
    const cur = currentRef.current;
    if (!cur || list.length === 0) return;
    const idx = list.findIndex((t) => t.id === cur.id);
    await play(list[Math.max(0, idx - 1)] ?? cur);
  }

  async function toggle() {
    if (!soundRef.current) return;
    const st = await soundRef.current.getStatusAsync();
    if (st.isLoaded && st.isPlaying) { await soundRef.current.pauseAsync(); setPlaying(false); }
    else if (st.isLoaded) { await soundRef.current.playAsync(); setPlaying(true); }
  }

  async function seekBy(seconds: number) {
    const sound = soundRef.current;
    if (!sound) return;
    const st = await sound.getStatusAsync();
    if (!st.isLoaded) return;
    const next = Math.min(Math.max(0, (st.positionMillis ?? 0) + seconds * 1000), st.durationMillis ?? 0);
    await sound.setPositionAsync(next);
    setPositionMs(next);
  }

  async function persistSession(nextToken: string, user: Me | null) {
    setToken(nextToken);
    setMe(user);
    await SecureStore.setItemAsync(STORAGE_KEYS.token, nextToken).catch(() => undefined);
  }

  async function logout() {
    await soundRef.current?.unloadAsync().catch(() => undefined);
    soundRef.current = null;
    setToken(null);
    setMe(null);
    setCurrent(null);
    setPlaying(false);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
  }

  async function submit(path: 'login' | 'register', email: string, password: string, displayName: string) {
    setBusy(true); setMsg('');
    try {
      const res = await fetch(apiUrl(`/api/v1/auth/${path}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path === 'register' ? { email, password, displayName } : { email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(data.error ?? 'خطا'); return; }
      await persistSession(data.token, data.user ?? null);
    } catch {
      setMsg('اتصال به سرور برقرار نشد');
    } finally {
      setBusy(false);
    }
  }

  if (!isConfigured) {
    return (
      <View style={s.center}>
        <StatusBar style="light" />
        <Text style={s.title}>تنظیم نشده</Text>
        <Text style={s.artist}>EXPO_PUBLIC_API_URL را ست کن (مثلاً http://192.168.1.10:4001) و دوباره اجرا کن.</Text>
      </View>
    );
  }

  if (restoring) {
    return (
      <View style={s.center}>
        <StatusBar style="light" />
        <ActivityIndicator color="#1db9a3" />
      </View>
    );
  }

  if (!token) return <AuthScreen busy={busy} msg={msg} onSubmit={submit} />;

  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      <View style={s.header}>
        <Text style={s.logo}>جامیو موزیک</Text>
        <Pressable onPress={() => void logout()}>
          <Text style={s.logout}>{me?.displayName ?? 'کاربر'} · خروج</Text>
        </Pressable>
      </View>
      {msg ? <Text style={s.msg}>{msg}</Text> : null}
      <FlatList
        data={tracks}
        keyExtractor={(t) => t.id}
        contentContainerStyle={{ paddingBottom: 190 }}
        renderItem={({ item }) => (
          <Pressable onPress={() => void play(item)} style={s.row}>
            <Text style={[s.title, current?.id === item.id && { color: '#1db9a3' }]}>{item.title}</Text>
            <Text style={s.artist}>{item.artistName}</Text>
          </Pressable>
        )}
      />
      {current && (
        <View style={s.now}>
          <Text style={s.nowTitle}>{current.title}</Text>
          <Text style={s.artist}>{current.artistName}</Text>
          <View style={s.progressTrack}>
            <View style={[s.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
          </View>
          <Text style={s.time}>
            {formatDuration(Math.floor(positionMs / 1000), 'fa')} / {formatDuration(Math.floor(durationMs / 1000), 'fa')}
          </Text>
          <View style={s.controls}>
            <Pressable onPress={() => void seekBy(-15)} style={s.ghostBtn}><Text style={s.ghostText}>‎−۱۵</Text></Pressable>
            <Pressable onPress={() => void playPrev()} style={s.ghostBtn}><Text style={s.ghostText}>قبلی</Text></Pressable>
            <Pressable onPress={() => void toggle()} style={s.btn}><Text style={s.btnText}>{playing ? 'توقف' : 'پخش'}</Text></Pressable>
            <Pressable onPress={() => void playNext()} style={s.ghostBtn}><Text style={s.ghostText}>بعدی</Text></Pressable>
            <Pressable onPress={() => void seekBy(15)} style={s.ghostBtn}><Text style={s.ghostText}>‎+۱۵</Text></Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

function AuthScreen({ busy, msg, onSubmit }: {
  busy: boolean;
  msg: string;
  onSubmit: (path: 'login' | 'register', email: string, password: string, displayName: string) => void;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.center}>
      <StatusBar style="light" />
      <Text style={s.logo}>جامیو موزیک</Text>
      <Text style={s.artist}>{mode === 'login' ? 'ورود به حساب' : 'ساخت حساب'}</Text>
      {mode === 'register' && (
        <TextInput style={s.input} placeholder="نام نمایشی" placeholderTextColor="#6b7280" value={displayName} onChangeText={setDisplayName} />
      )}
      <TextInput style={s.input} placeholder="ایمیل" placeholderTextColor="#6b7280" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
      <TextInput style={s.input} placeholder="رمز" placeholderTextColor="#6b7280" secureTextEntry value={password} onChangeText={setPassword} />
      {msg ? <Text style={s.msg}>{msg}</Text> : null}
      <Pressable disabled={busy} style={s.btn} onPress={() => onSubmit(mode, email, password, displayName)}>
        <Text style={s.btnText}>{busy ? '…' : mode === 'login' ? 'ورود' : 'ساخت حساب'}</Text>
      </Pressable>
      <Pressable onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); }}>
        <Text style={s.link}>{mode === 'login' ? 'حساب نداری؟ ثبت‌نام کن' : 'قبلاً ثبت‌نام کردی؟ وارد شو'}</Text>
      </Pressable>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b0d10', paddingTop: 48, paddingHorizontal: 16 },
  center: { flex: 1, backgroundColor: '#0b0d10', paddingTop: 80, paddingHorizontal: 24, justifyContent: 'flex-start' },
  header: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  logo: { color: '#f2f4f8', fontSize: 26, fontWeight: '700', textAlign: 'right' },
  logout: { color: '#9aa3ad', fontSize: 13 },
  row: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#23282f' },
  title: { color: '#f2f4f8', fontSize: 15, fontWeight: '600', textAlign: 'right' },
  artist: { color: '#9aa3ad', fontSize: 12, textAlign: 'right', marginTop: 4 },
  input: { backgroundColor: '#14171c', borderColor: '#23282f', borderWidth: 1, borderRadius: 10, color: '#f2f4f8', paddingHorizontal: 14, paddingVertical: 12, textAlign: 'right', marginTop: 10 },
  msg: { color: '#e05565', textAlign: 'right', marginTop: 10 },
  link: { color: '#1db9a3', textAlign: 'center', marginTop: 14 },
  now: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: '#14171c', padding: 14, borderTopWidth: 1, borderTopColor: '#23282f' },
  nowTitle: { color: '#f2f4f8', fontWeight: '700', textAlign: 'right' },
  progressTrack: { height: 4, backgroundColor: '#23282f', borderRadius: 2, marginTop: 10, overflow: 'hidden' },
  progressFill: { height: 4, backgroundColor: '#1db9a3' },
  time: { color: '#9aa3ad', fontSize: 11, marginTop: 6, textAlign: 'left' },
  controls: { flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' },
  btn: { flex: 1, backgroundColor: '#1db9a3', borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnText: { color: '#04211d', fontWeight: '700' },
  ghostBtn: { paddingHorizontal: 12, borderRadius: 10, paddingVertical: 12, borderWidth: 1, borderColor: '#23282f', alignItems: 'center' },
  ghostText: { color: '#f2f4f8' },
});
