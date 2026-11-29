import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import type { Track } from '@jamiomusic/core';
import { apiUrl } from './config';
import { s } from './styles';
import { theme } from './theme';

interface AlbumSummary {
  albumTitle: string;
  artistName: string;
  trackCount: number;
  tracks: Track[];
}

export interface ArchivePanelProps {
  onPlayTracks: (tracks: Track[]) => void;
}

export function ArchivePanel({ onPlayTracks }: ArchivePanelProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [genres, setGenres] = useState<Array<{ genre: string; count: number }>>([]);
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);

  async function loadArchive(genre?: string | null) {
    setLoading(true);
    try {
      const qs = genre ? `?genre=${encodeURIComponent(genre)}&limit=20` : '?limit=20';
      const [archRes, albRes] = await Promise.all([
        fetch(apiUrl(`/api/v1/archive${qs}`)),
        fetch(apiUrl('/api/v1/albums?limit=8')),
      ]);
      if (archRes.ok) {
        const d = (await archRes.json()) as {
          tracks?: Track[];
          facets?: { genres?: Array<{ genre: string; count: number }> };
        };
        setTracks(d.tracks ?? []);
        if (d.facets?.genres) setGenres(d.facets.genres.slice(0, 8));
      }
      if (albRes.ok) {
        const a = (await albRes.json()) as { albums?: AlbumSummary[] };
        setAlbums(a.albums ?? []);
      }
    } catch {
      // ignore network error
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={{ marginBottom: 8 }}>
      <Pressable
        onPress={() => {
          const next = !open;
          setOpen(next);
          if (next && albums.length === 0) void loadArchive(selectedGenre);
        }}
      >
        <Text style={s.link}>📀 آلبوم‌ها و آرشیو {open ? '▴' : '▾'}</Text>
      </Pressable>
      {open && (
        <View style={{ marginTop: 6, gap: 8 }}>
          {loading && <ActivityIndicator size="small" color={theme.accent} />}
          {genres.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {genres.map((g) => (
                <Pressable
                  key={g.genre}
                  onPress={() => {
                    const nextG = selectedGenre === g.genre ? null : g.genre;
                    setSelectedGenre(nextG);
                    void loadArchive(nextG);
                  }}
                  style={[s.profileChip, selectedGenre === g.genre && s.profileChipOn]}
                >
                  <Text style={[s.ghostText, selectedGenre === g.genre && s.shuffleTextOn]}>
                    {g.genre} ({g.count})
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
          {albums.slice(0, 5).map((alb) => (
            <Pressable
              key={`${alb.artistName}-${alb.albumTitle}`}
              onPress={() => alb.tracks?.length && onPlayTracks(alb.tracks)}
              style={s.row}
            >
              <Text style={s.title}>💿 {alb.albumTitle}</Text>
              <Text style={s.artist}>{alb.artistName} · {alb.trackCount} قطعه</Text>
            </Pressable>
          ))}
          {tracks.length > 0 && (
            <Pressable onPress={() => onPlayTracks(tracks)}>
              <Text style={s.link}>▶ پخش آرشیو فیلترشده ({tracks.length})</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
