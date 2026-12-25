/**
 * Cold-start brand moment.
 *
 * Android's own splash (the drawable-* splashscreen_logo bitmaps) cannot animate
 * static bitmap, so the first thing the app paints after the bundle boots is this:
 * the Kanzhe mark springs in, two accent rings bloom out of it, the wordmark rises
 * and a small equalizer starts breathing. It holds ~1.5s and hands off to the app.
 *
 * Everything is `useNativeDriver` transform/opacity, so it costs nothing on the UI
 * thread and cannot stutter during the first render of the real screens.
 */
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { BrandMark } from './BrandMark';
import { useAppTheme } from './theme';
import { useReducedMotion } from './ui/reduced-motion';
import { FONT } from './ui/tokens';

const HOLD_MS = 1500;
const OUT_MS = 320;

export function BrandSplash({ onDone }: { onDone: () => void }) {
  const { theme } = useAppTheme();
  const reduceMotion = useReducedMotion();
  const [gone, setGone] = useState(false);
  // The parent re-renders for unrelated state every few hundred ms; a new
  // `onDone` identity per render used to re-run the effect and restart the
  // splash. Keep the latest callback in a ref and key the effect on motion only.
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const overlay = useRef(new Animated.Value(1)).current;
  const logoScale = useRef(new Animated.Value(0.78)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const glow = useRef(new Animated.Value(0)).current;
  const ringA = useRef(new Animated.Value(0)).current;
  const ringB = useRef(new Animated.Value(0)).current;
  const wordY = useRef(new Animated.Value(10)).current;
  const wordOpacity = useRef(new Animated.Value(0)).current;
  const bars = useRef([0, 1, 2, 3, 4].map(() => new Animated.Value(0.25))).current;
  const barOpacity = useRef(new Animated.Value(0)).current;

  const accent = theme.accent;

  useEffect(() => {
    if (reduceMotion) {
      const still = setTimeout(() => {
        setGone(true);
        onDoneRef.current();
      }, 250);
      return () => clearTimeout(still);
    }
    const ring = (v: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(v, {
            toValue: 1,
            duration: 1700,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }),
        ]),
      );

    const barLoop = (v: Animated.Value, phase: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(phase),
          Animated.timing(v, {
            toValue: 1,
            duration: 320 + phase * 0.6,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(v, {
            toValue: 0.25,
            duration: 320 + phase * 0.6,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ]),
      );

    Animated.parallel([
      Animated.spring(logoScale, { toValue: 1, friction: 6, tension: 90, useNativeDriver: true }),
      Animated.timing(logoOpacity, { toValue: 1, duration: 260, useNativeDriver: true }),
      Animated.timing(glow, { toValue: 1, duration: 700, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.sequence([
        Animated.delay(280),
        Animated.parallel([
          Animated.timing(wordY, { toValue: 0, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
          Animated.timing(wordOpacity, { toValue: 1, duration: 380, useNativeDriver: true }),
          Animated.timing(barOpacity, { toValue: 1, duration: 300, useNativeDriver: true }),
        ]),
      ]),
    ]).start();

    ring(ringA, 120).start();
    ring(ringB, 720).start();
    bars.forEach((v, i) => barLoop(v, i * 140).start());

    const timer = setTimeout(() => {
      Animated.timing(overlay, { toValue: 0, duration: OUT_MS, easing: Easing.in(Easing.quad), useNativeDriver: true })
        .start(() => {
          setGone(true);
          onDoneRef.current();
        });
    }, HOLD_MS);

    return () => clearTimeout(timer);
  }, [overlay, logoScale, logoOpacity, glow, wordY, wordOpacity, barOpacity, ringA, ringB, bars, reduceMotion]);

  if (gone) return null;

  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFillObject, styles.layer, { opacity: overlay, backgroundColor: theme.bg }]}>
      {/* soft accent bloom behind the mark */}
      <Animated.View
        style={[
          styles.glow,
          {
            backgroundColor: accent,
            opacity: glow.interpolate({ inputRange: [0, 1], outputRange: [0, 0.16] }),
            transform: [{ scale: glow.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }],
          },
        ]}
      />

      <View style={styles.center}>
        <View style={styles.markWrap}>
          {[ringA, ringB].map((v, i) => (
            <Animated.View
              key={i}
              style={[
                styles.ring,
                {
                  borderColor: accent,
                  opacity: v.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.45, 0] }),
                  transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 2.15] }) }],
                },
              ]}
            />
          ))}
          <Animated.View style={{ opacity: logoOpacity, transform: [{ scale: logoScale }] }}>
            <LinearGradient
              colors={[theme.accent, theme.accentSoft]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[styles.orb, { shadowColor: theme.accent }]}
            >
              <BrandMark size={54} color={theme.onAccent} />
            </LinearGradient>
          </Animated.View>
        </View>

        <Animated.View style={{ alignItems: 'center', opacity: wordOpacity, transform: [{ translateY: wordY }] }}>
          <Text style={[styles.word, { color: theme.accentText }]}>رادیو کانژه</Text>
          <View style={styles.bars}>
            {bars.map((v, i) => (
              <Animated.View
                key={i}
                style={[
                  styles.bar,
                  {
                    backgroundColor: accent,
                    opacity: barOpacity,
                    transform: [{ scaleY: v }],
                  },
                ]}
              />
            ))}
          </View>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  layer: { zIndex: 999, elevation: 999, alignItems: 'center', justifyContent: 'center' },
  center: { alignItems: 'center', justifyContent: 'center' },
  glow: { position: 'absolute', width: 320, height: 320, borderRadius: 160 },
  markWrap: { width: 132, height: 132, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 132, height: 132, borderRadius: 66, borderWidth: 1.5 },
  orb: {
    width: 108,
    height: 108,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.35,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 12,
  },
  word: { marginTop: 18, fontFamily: FONT.bold, fontSize: 13, letterSpacing: 0.6 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 18, marginTop: 12 },
  bar: { width: 3.5, height: 18, borderRadius: 2 },
});
