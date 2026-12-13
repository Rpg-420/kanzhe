import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { apiUrl, isApiConfigured } from './config';
import { useAppTheme } from './theme';

const PROXIED_COVER_HOSTS = [
  'i.ytimg.com',
  'yt3.ggpht.com',
  'scdn.co',
  'spotifycdn.com',
  'mzstatic.com',
  'dzcdn.net',
  'rjassets.com',
];

function resolveCoverUri(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /\.svg(?:$|\?)/i.test(trimmed)) return undefined;
  if (trimmed.startsWith('/')) {
    return isApiConfigured() ? apiUrl(trimmed) : undefined;
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const host = new URL(trimmed).hostname.toLowerCase();
      if (isApiConfigured() && PROXIED_COVER_HOSTS.some((h) => host === h || host.endsWith('.' + h))) {
        return apiUrl(`/api/v1/covers/proxy?url=${encodeURIComponent(trimmed)}`);
      }
    } catch { /* ignore */ }
  }
  return trimmed;
}

/**
 * Cover art with a theme-aware fallback.
 *
 * A failed or missing image renders a soft gradient tile matching the active
 * Dark / OLED / Light theme and accent palette.
 */
export function CoverArt({
  uri,
  size = 48,
  radius = 8,
}: {
  uri?: string | null;
  size?: number;
  radius?: number;
}) {
  const { theme } = useAppTheme();
  const resolvedUri = resolveCoverUri(uri);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [resolvedUri]);

  const frame = { width: size, height: size, borderRadius: radius };
  const gradColors: [string, string] = theme.mode === 'light'
    ? [theme.surfaceElevated, theme.border]
    : ['#1b2430', '#11161d'];
  const fallback = (
    <LinearGradient
      colors={gradColors}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.fallbackPlain, frame, { backgroundColor: theme.card }]}
    >
      <Ionicons name="musical-notes" size={Math.max(16, Math.round(size * 0.4))} color={theme.accent} />
    </LinearGradient>
  );

  if (!resolvedUri || failed) return fallback;

  return (
    <View style={[frame, { overflow: 'hidden', backgroundColor: theme.card }]}>
      <View style={StyleSheet.absoluteFill}>{fallback}</View>
      <Image
        source={{ uri: resolvedUri }}
        // Android does not clip an absolutely-filled Image to the parent's
        // borderRadius; without the radius on the image itself the cover's square
        // corners painted over the rounded frame ("the cover sticks out").
        style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
        resizeMode="cover"
        onError={() => setFailed(true)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // No border here: a hairline drawn under a real cover peeked past the rounded
  // corners as a white edge — the "background is smaller than the image" artefact.
  fallbackPlain: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
