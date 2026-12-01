import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { theme } from './theme';

/**
 * Cover art with a real fallback.
 *
 * An `<Image>` whose URL 404s paints an empty rectangle, which is exactly what a
 * deleted album looked like before. A failed load now falls back to the same
 * gradient tile a track without artwork gets, and a slow one keeps the gradient
 * underneath so the card never flashes white.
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
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [uri]);

  const frame = { width: size, height: size, borderRadius: radius };
  const fallback = (
    <LinearGradient
      colors={['#1b2430', '#11161d']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.fallback, frame]}
    >
      <Ionicons name="musical-notes" size={Math.max(16, Math.round(size * 0.4))} color={theme.accent} />
    </LinearGradient>
  );

  if (!uri || failed) return fallback;

  return (
    <View style={[frame, { overflow: 'hidden' }]}>
      <View style={StyleSheet.absoluteFill}>{fallback}</View>
      <Image
        source={{ uri }}
        style={StyleSheet.absoluteFill}
        resizeMode="cover"
        onError={() => setFailed(true)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: theme.border,
  },
});
