/**
 * Cold-start brand moment.
 *
 * Android's own splash (the drawable-* splashscreen_logo bitmaps) cannot animate
 * static bitmap, so the first thing the app paints after the bundle boots is this:
 * the Kanzhe mark springs in, two accent rings bloom out of it, the wordmark rises
 * and then the mark's three stems, the needle dot and the three «ژ» bars breathe as
 * one equalizer on the animated avatar's 1.6s loop. It holds ~1.5s and hands off.
 *
 * Everything is `useNativeDriver` transform/opacity, so it costs nothing on the UI
 * thread and cannot stutter during the first render of the real screens.
 */
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { brandMarkGeometry } from './BrandMark';
import { useAppTheme } from './theme';
import { useReducedMotion } from './ui/reduced-motion';
import { FONT } from './ui/tokens';

const HOLD_MS = 1500;
const OUT_MS = 320;
/** Half an equalizer cycle: up + down = 1.6s, the same period as the animated avatar. */
const BEAT_MS = 800;
const MARK_SIZE = 54;

/** Mark stems: peak scale and phase, matching the avatar SVG (5→8.5, 10→12.2, 4→7.5 grid units). */
const STEM_PEAKS = [1.7, 1.22, 1.875] as const;
const STEM_DELAYS = [200, 620, 1020] as const;
/** The needle dot's pulse: 33 → 36.5 on the avatar's 1024 grid. */
const DOT_PEAK = 36.5 / 33;
/** The three «ژ» bars: base height (px), peak scale and phase, mirroring 28→50 · 46→24 · 34→56. */
const BAR_ROWS = [
  { height: 12, peak: 50 / 28, delay: 300 },
  { height: 20, peak: 24 / 46, delay: 800 },
  { height: 15, peak: 56 / 34, delay: 1250 },
] as const;

/**
 * scaleY grows around the element's centre, so a bar standing on a fixed baseline
 * needs a compensating translateY: half its height times (1 − scale).
 */
function standingOnBaseline(value: Animated.Value, height: number, peak: number) {
  const lo = Math.min(1, peak);
  const hi = Math.max(1, peak);
  return {
    transform: [
      {
        translateY: value.interpolate({
          inputRange: [lo, hi],
          outputRange: [(height / 2) * (1 - lo), (height / 2) * (1 - hi)],
        }),
      },
      { scaleY: value },
    ],
  };
}

/** Animated twin of <BrandMark>: same pixels, with the stems and the dot beating like the avatar. */
function LiveMark({
  size,
  color,
  stems,
  dot,
}: {
  size: number;
  color: string;
  stems: Animated.Value[];
  dot: Animated.Value;
}) {
  const { u, stroke, arc, stems: grid, dot: dotGeom } = brandMarkGeometry(size);
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute',
          left: arc.left,
          top: arc.top,
          width: arc.diameter,
          height: arc.diameter,
          borderRadius: arc.diameter / 2,
          borderWidth: stroke,
          borderColor: color,
          borderBottomColor: 'transparent',
        }}
      />
      {grid.map(([x, topY, h], i) => {
        const height = h * u;
        return (
          <View
            key={i}
            style={{ position: 'absolute', left: x * u - stroke / 2, top: topY * u, width: stroke, height }}
          >
            <Animated.View
              style={[
                { flex: 1, borderRadius: stroke, backgroundColor: color },
                standingOnBaseline(stems[i]!, height, STEM_PEAKS[i]!),
              ]}
            />
          </View>
        );
      })}
      <Animated.View
        style={{
          position: 'absolute',
          left: dotGeom.cx - dotGeom.diameter / 2,
          top: dotGeom.cy - dotGeom.diameter / 2,
          width: dotGeom.diameter,
          height: dotGeom.diameter,
          borderRadius: dotGeom.diameter / 2,
          backgroundColor: color,
          transform: [{ scale: dot }],
        }}
      />
    </View>
  );
}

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
  const barOpacity = useRef(new Animated.Value(0)).current;
  const stems = useRef([0, 1, 2].map(() => new Animated.Value(1))).current;
  const dot = useRef(new Animated.Value(1)).current;
  const bars = useRef([0, 1, 2].map(() => new Animated.Value(1))).current;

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

    // One beat = up + down (1.6s). `delay` only offsets the first beat, so every
    // bar keeps the same period and the loop never drifts apart.
    const beat = (v: Animated.Value, peak: number, delay: number, stop: Array<() => void>) => {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(v, {
            toValue: peak,
            duration: BEAT_MS,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(v, {
            toValue: 1,
            duration: BEAT_MS,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ]),
      );
      if (delay > 0) {
        const kick = setTimeout(() => loop.start(), delay);
        stop.push(() => {
          clearTimeout(kick);
          loop.stop();
        });
      } else {
        loop.start();
        stop.push(() => loop.stop());
      }
    };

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

    const stops: Array<() => void> = [];
    const ringLoopA = ring(ringA, 120);
    ringLoopA.start();
    stops.push(() => ringLoopA.stop());
    const ringLoopB = ring(ringB, 720);
    ringLoopB.start();
    stops.push(() => ringLoopB.stop());
    stems.forEach((v, i) => beat(v, STEM_PEAKS[i]!, STEM_DELAYS[i]!, stops));
    beat(dot, DOT_PEAK, 0, stops);
    bars.forEach((v, i) => {
      const row = BAR_ROWS[i]!;
      beat(v, row.peak, row.delay, stops);
    });

    const timer = setTimeout(() => {
      Animated.timing(overlay, { toValue: 0, duration: OUT_MS, easing: Easing.in(Easing.quad), useNativeDriver: true })
        .start(() => {
          setGone(true);
          onDoneRef.current();
        });
    }, HOLD_MS);

    return () => {
      clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
  }, [overlay, logoScale, logoOpacity, glow, wordY, wordOpacity, barOpacity, ringA, ringB, stems, bars, dot, reduceMotion]);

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
              <LiveMark size={MARK_SIZE} color={theme.onAccent} stems={stems} dot={dot} />
            </LinearGradient>
          </Animated.View>
        </View>

        <Animated.View style={{ alignItems: 'center', opacity: wordOpacity, transform: [{ translateY: wordY }] }}>
          <Text style={[styles.word, { color: theme.accentText }]}>رادیو کانژه</Text>
          <View style={styles.bars}>
            {bars.map((v, i) => {
              const row = BAR_ROWS[i]!;
              return (
                <Animated.View
                  key={i}
                  style={[
                    styles.bar,
                    { height: row.height, backgroundColor: accent, opacity: barOpacity },
                    standingOnBaseline(v, row.height, row.peak),
                  ]}
                />
              );
            })}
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
  word: { marginTop: 18, fontFamily: FONT.bold, fontSize: 13 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 22, marginTop: 10 },
  bar: { width: 5, borderRadius: 2.5 },
});
