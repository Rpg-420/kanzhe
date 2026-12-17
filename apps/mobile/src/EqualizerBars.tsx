/**
 * Animated 3-bar audio-reactive equalizer indicator (native-driver scaleY).
 */
import { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useAppTheme } from './theme';
import { useReducedMotion } from './ui/reduced-motion';

export function EqualizerBars({
  playing,
  color,
  size = 14,
  bars = 3,
}: {
  playing: boolean;
  color?: string;
  size?: number;
  bars?: 3 | 5;
}) {
  const { theme } = useAppTheme();
  const reduceMotion = useReducedMotion();
  const barColor = color ?? theme.accent;
  const bar1 = useRef(new Animated.Value(0.35)).current;
  const bar2 = useRef(new Animated.Value(0.75)).current;
  const bar3 = useRef(new Animated.Value(0.5)).current;
  const bar4 = useRef(new Animated.Value(0.65)).current;
  const bar5 = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    if (!playing || reduceMotion) {
      bar1.setValue(0.35);
      bar2.setValue(0.6);
      bar3.setValue(0.4);
      bar4.setValue(0.55);
      bar5.setValue(0.3);
      return;
    }

    const pulse = (val: Animated.Value, toHigh: number, toLow: number, dur: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(val, { toValue: toHigh, duration: dur, useNativeDriver: true }),
          Animated.timing(val, { toValue: toLow, duration: dur, useNativeDriver: true }),
        ]),
      );

    const anims = [
      pulse(bar1, 1, 0.25, 360),
      pulse(bar2, 1, 0.3, 280),
      pulse(bar3, 0.95, 0.2, 420),
      ...(bars === 5 ? [pulse(bar4, 1, 0.28, 310), pulse(bar5, 0.9, 0.22, 390)] : []),
    ];
    for (const a of anims) a.start();

    return () => {
      for (const a of anims) a.stop();
    };
  }, [playing, bars, reduceMotion, bar1, bar2, bar3, bar4, bar5]);

  const activeBars = bars === 5 ? [bar1, bar2, bar3, bar4, bar5] : [bar1, bar2, bar3];
  const barWidth = Math.max(2, Math.round(size * 0.2));
  return (
    <View style={[styles.wrap, { height: size, gap: Math.max(2, Math.round(size * 0.14)) }]}>
      {activeBars.map((anim, idx) => (
        <Animated.View
          key={idx}
          style={[
            styles.bar,
            {
              width: barWidth,
              height: size,
              backgroundColor: barColor,
              transform: [{ scaleY: anim }],
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  bar: {
    borderRadius: 2,
  },
});
