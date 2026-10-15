/**
 * Jamio Music mobile — real playback via expo-av from the same API.
 * Set EXPO_PUBLIC_API_URL (e.g. http://<LAN-IP>:4001) and run `npm run start`.
 */
import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Audio } from 'expo-av';
import type { Track } from '@jamiomusic/core';

const API = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.17.4.17:4001';

export default function App() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [current, setCurrent] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const soundRef = useRef<Audio.Sound | null>(null);

  useEffect(() => {
    Audio.setAudioModeAsync({ playsInSilentModeIOS: true, interruptionModeAndroid: 1, staysActiveInBackground: true }).catch(() => {});
    fetch(`${API}/api/v1/tracks`)
      .then((r) => r.json())
      .then((d) => setTracks(d.tracks ?? []))
      .catch(() => {});
    return () => { soundRef.current?.unloadAsync().catch(() => {}); };
  }, []);

  async function play(t: Track) {
    try {
      if (soundRef.current) { await soundRef.current.unloadAsync(); soundRef.current = null; }
      const { sound } = await Audio.Sound.createAsync(
        { uri: t.streamUrl.startsWith('/api') ? `${API}${t.streamUrl}` : t.streamUrl },
        { shouldPlay: true },
      );
      soundRef.current = sound;
      setCurrent(t);
      setPlaying(true);
      sound.setOnPlaybackStatusUpdate((st) => {
        if (!st.isLoaded) return;
        if (st.didJustFinish) void playNext();
        setPlaying(Boolean(st.isPlaying));
      });
      fetch(`${API}/api/v1/tracks/${t.id}/plays`, { method: 'POST' }).catch(() => {});
    } catch {
      setPlaying(false);
    }
  }

  async function playNext() {
    if (!current) return;
    const idx = tracks.findIndex((t) => t.id === current.id);
    const next = tracks[(idx + 1) % tracks.length];
    if (next) await play(next);
  }

  async function toggle() {
    if (!soundRef.current) return;
    const st = await soundRef.current.getStatusAsync();
    if (st.isLoaded && st.isPlaying) { await soundRef.current.pauseAsync(); setPlaying(false); }
    else { await soundRef.current.playAsync(); setPlaying(true); }
  }

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      <Text style={s.logo}>جامیو موزیک</Text>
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
          <Pressable onPress={() => void toggle()} style={s.btn}>
            <Text style={{ color: '#04211d', fontWeight: '700' }}>{playing ? 'توقف' : 'پخش'}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b0d10', paddingTop: 48, paddingHorizontal: 16 },
  logo: { color: '#f2f4f8', fontSize: 26, fontWeight: '700', marginBottom: 16, textAlign: 'right' },
  row: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#23282f' },
  title: { color: '#f2f4f8', fontSize: 15, fontWeight: '600', textAlign: 'right' },
  artist: { color: '#9aa3ad', fontSize: 12, textAlign: 'right' },
  now: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: '#14171c', padding: 14, borderTopWidth: 1, borderTopColor: '#23282f' },
  nowTitle: { color: '#f2f4f8', fontWeight: '700', textAlign: 'right' },
  btn: { backgroundColor: '#1db9a3', borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 10 },
});
