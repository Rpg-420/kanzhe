import React from 'react';
import { Image, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { theme } from './theme';

export function CoverArt({
  uri,
  size = 48,
  radius = 8,
}: {
  uri?: string | null;
  size?: number;
  radius?: number;
}) {
  if (uri) {
    return (
      <Image
        source={{ uri }}
        style={{ width: size, height: size, borderRadius: radius, backgroundColor: theme.surfaceElevated }}
        resizeMode="cover"
      />
    );
  }
  return (
    <LinearGradient
      colors={['#1b2430', '#11161d']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.fallback, { width: size, height: size, borderRadius: radius }]}
    >
      <Ionicons name="musical-notes" size={Math.max(16, Math.round(size * 0.4))} color={theme.accent} />
    </LinearGradient>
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
