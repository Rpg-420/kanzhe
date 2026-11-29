import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import type { Track } from '@jamiomusic/core';
import { apiUrl } from './config';
import { s } from './styles';
import { theme } from './theme';

const PRESETS = [
  { label: '🏃 باشگاه', prompt: 'آهنگ‌های پر انرژی برای ورزش و باشگاه' },
  { label: '☕ آرامش', prompt: 'موزیک آرام و ملایم برای تمرکز' },
  { label: '🚘 جاده', prompt: 'آهنگ‌های ریتمیک برای رانندگی در جاده' },
  { label: '🎉 مهمانی', prompt: 'موزیک شاد برای دورهمی' },
];

export interface AiMixPanelProps {
  onPlayTracks: (tracks: Track[]) => void;
}

export function AiMixPanel({ onPlayTracks }: AiMixPanelProps) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [mixTitle, setMixTitle] = useState('');
  const [tracks, setTracks] = useState<Track[]>([]);

  async function generate(custom?: string) {
    const q = (custom ?? prompt).trim();
    if (!q) return;
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/v1/ai/prompt-playlist'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: q, limit: 15 }),
      });
      if (res.ok) {
        const data = (await res.json()) as { title?: string; tracks?: Track[] };
        setMixTitle(data.title ?? 'میکس هوشمند');
        setTracks(data.tracks ?? []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={{ marginBottom: 8 }}>
      <Pressable onPress={() => setOpen((v) => !v)}>
        <Text style={s.link}>✨ میکس هوش مصنوعی {open ? '▴' : '▾'}</Text>
      </Pressable>
      {open && (
        <View style={{ marginTop: 6, gap: 8 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map((p) => (
              <Pressable
                key={p.label}
                onPress={() => {
                  setPrompt(p.prompt);
                  void generate(p.prompt);
                }}
                style={s.profileChip}
              >
                <Text style={s.ghostText}>{p.label}</Text>
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <TextInput
              style={[s.input, { flex: 1, marginTop: 0 }]}
              placeholder="حال و هوای میکس را بنویس..."
              placeholderTextColor={theme.placeholder}
              value={prompt}
              onChangeText={setPrompt}
            />
            <Pressable onPress={() => void generate()} disabled={loading}>
              <Text style={s.link}>{loading ? '...' : 'بساز'}</Text>
            </Pressable>
          </View>
          {loading && <ActivityIndicator size="small" color={theme.accent} />}
          {tracks.length > 0 && (
            <Pressable onPress={() => onPlayTracks(tracks)} style={s.row}>
              <Text style={s.title}>▶ {mixTitle} ({tracks.length} قطعه)</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
