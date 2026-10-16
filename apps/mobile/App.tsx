/**
 * Jamio Music mobile — real playback via expo-av from the same API.
 * Set EXPO_PUBLIC_API_URL (e.g. http://<LAN-IP>:4001) and run `npm run start`.
 * There is no baked-in server address: if the env var is missing the app says so.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Audio } from 'expo-av';
import type { Track } from '@jamiomusic/core';

const API = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '') ?? '';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [current, setCurrent] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const soundRef = useRef<Audio.Sound | null>(null);
  const currentRef = useRef<Track | null>(null);
  const tracksRef = useRef<Track[]>([]);
  useEffect(() => { currentRef.current = current; }, [current]);
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);

  const abs = (url: string) => (url.startsWith('http') ? url : `${API}${url}`);
  const authHeaders = useCallback(
    (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token],
  );

  useEffect(() => {
    Audio.setAudioModeAsync({ playsInSilentModeIOS: true, interruptionModeAndroid: 1, staysActiveInBackground: true }).catch(() => {});
    return () => { soundRef.current?.unloadAsync().catch(() => {}); };
  }, []);

  const loadTracks = useCallback(async () => {
    if (!API) return;
    const res = await fetch(`${API}/api/v1/tracks`);
    const data = await res.json();
    setTracks(data.tracks ?? []);
  }, []);

  useEffect(() => { if (token) loadTracks().catch(() => setMsg('بارگذاری کاتالوگ نشد')); }, [token, loadTracks]);

  async function play(t: Track) {
    if (!API) return;
    try {
      if (soundRef.current) { await soundRef.current.unloadAsync(); soundRef.current = null; }
      const { sound } = await Audio.Sound.createAsync({ uri: abs(t.streamUrl) }, { shouldPlay: true });
      soundRef.current = sound;
      setCurrent(t);
      setPlaying(true);
      sound.setOnPlaybackStatusUpdate((st) => {
        if (!st.isLoaded) return;
        if (st.didJustFinish) void playNext();
        setPlaying(Boolean(st.isPlaying));
      });
      fetch(`${API}/api/v1/tracks/${t.id}/plays`, { method: 'POST', headers: authHeaders() }).catch(() => {});
    } catch {
      setPlaying(false);
      setMsg('این استریم پخش نشد');
    }
  }

  // Reads refs, not the captured render state — fixes the stale-closure skip.
  async function playNext() {
    const list = tracksRef.current;
    const cur = currentRef.current;
    if (!cur || list.length === 0) return;
    const idx = list.findIndex((t) => t.id === cur.id);
    const next = list[(idx + 1) % list.length];
    if (next) await play(next);
  }

  async function toggle() {
    if (!soundRef.current) return;
    const st = await soundRef.current.getStatusAsync();
    if (st.isLoaded && st.isPlaying) { await soundRef.current.pauseAsync(); setPlaying(false); }
    else if (st.isLoaded) { await soundRef.current.playAsync(); setPlaying(true); }
  }

  async function submit(path: 'login' | 'register', email: string, password: string, displayName: string) {
    setBusy(true); setMsg('');
    try {
      const res = await fetch(`${API}/api/v1/auth/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path === 'register' ? { email, password, displayName } : { email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(data.error ?? 'خطا'); return; }
      setToken(data.token);
      setMe(data.user);
    } catch {
      setMsg('اتصال به سرور برقرار نشد');
    } finally {
      setBusy(false);
    }
  }

  if (!API) {
    return (
      <View style={s.center}>
        <StatusBar style="light" />
        <Text style={s.title}>تنظیم نشده</Text>
        <Text style={s.artist}>EXPO_PUBLIC_API_URL را ست کن (مثلاً http://192.168.1.10:4001) و دوباره اجرا کن.</Text>
      </View>
    );
  }

  if (!token) return <AuthScreen busy={busy} msg={msg} onSubmit={submit} />;

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      <View style={s.header}>
        <Text style={s.logo}>جامیو موزیک</Text>
        <Pressable onPress={() => { soundRef.current?.unloadAsync().catch(() => {}); soundRef.current = null; setToken(null); setMe(null); setCurrent(null); }}>
          <Text style={s.logout}>{me?.displayName ?? 'کاربر'} · خروج</Text>
        </Pressable>
      </View>
      {msg ? <Text style={s.msg}>{msg}</Text> : null}
      <FlatList
        data={tracks}
        keyExtractor={(t) => t.id}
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
          <View style={s.controls}>
            <Pressable onPress={() => void playNext()} style={s.ghostBtn}><Text style={s.ghostText}>بعدی</Text></Pressable>
            <Pressable onPress={() => void toggle()} style={s.btn}><Text style={s.btnText}>{playing ? 'توقف' : 'پخش'}</Text></Pressable>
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
        <Text style={s.link}>{mode === 'login' ? 'حساب نداری؟ ثبتنام کن' : 'قبلاً ثبتنام کردی؟ وارد شو'}</Text>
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
  controls: { flexDirection: 'row', gap: 10, marginTop: 10 },
  btn: { flex: 1, backgroundColor: '#1db9a3', borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnText: { color: '#04211d', fontWeight: '700' },
  ghostBtn: { paddingHorizontal: 18, borderRadius: 10, paddingVertical: 12, borderWidth: 1, borderColor: '#23282f', alignItems: 'center' },
  ghostText: { color: '#f2f4f8' },
});
