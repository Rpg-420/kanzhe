/**
 * The app's visual vocabulary.
 *
 * Screens compose these instead of re-inventing padding, radii and press states,
 * which is what makes a 9,000-track app feel like one product rather than a set of
 * screens. Everything is RTL-aware through the shared language context.
 */
import React, { useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from './Icon';
import { useAppLang } from '../i18n';
import { useAppTheme, type Theme } from '../theme';
import { ELEVATION, FONT, GUTTER, MOTION, RADIUS, SPACE, TYPE, typeStyle } from './tokens';
import { useReducedMotion } from './reduced-motion';

/** A screen body: vertical scroll, consistent gutters, optional header slot. */
export function Screen({
  children,
  header,
  contentStyle,
  scroll = true,
}: {
  children: React.ReactNode;
  header?: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  scroll?: boolean;
}) {
  const { theme } = useAppTheme();
  const body = (
    <View style={[{ paddingHorizontal: GUTTER, paddingBottom: 140, gap: SPACE.lg }, contentStyle]}>{children}</View>
  );
  if (!scroll) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {header}
        {body}
      </View>
    );
  }
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={{ paddingTop: SPACE.sm }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {header}
      {body}
    </ScrollView>
  );
}

/** Press feedback that reads on a dark surface without moving the layout. */
export function PressableScale({
  children,
  onPress,
  onLongPress,
  style,
  disabled,
  scaleTo = 0.975,
  accessibilityLabel,
  accessibilityRole = 'button',
  accessibilityState,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  scaleTo?: number;
  accessibilityLabel?: string;
  accessibilityRole?: 'button' | 'link' | 'tab' | 'switch';
  /** Forwarded so a tab can report `selected` to screen readers. */
  accessibilityState?: { selected?: boolean; disabled?: boolean; expanded?: boolean };
}) {
  const reduceMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const flat = StyleSheet.flatten(style);
  // Flex sizing must live on the outer Pressable (the real flex item) or the
  // pressed surface collapses to its intrinsic width inside a wrapping row.
  const outerFlex = flat
    ? {
        ...(flat.flex !== undefined ? { flex: flat.flex } : null),
        ...(flat.flexGrow !== undefined ? { flexGrow: flat.flexGrow } : null),
        ...(flat.flexBasis !== undefined ? { flexBasis: flat.flexBasis } : null),
        ...(flat.flexShrink !== undefined ? { flexShrink: flat.flexShrink } : null),
        ...(flat.alignSelf !== undefined ? { alignSelf: flat.alignSelf } : null),
      }
    : undefined;
  const hasOuterFlex = outerFlex && Object.keys(outerFlex).length > 0 ? outerFlex : undefined;
  const animate = (to: number) => {
    if (reduceMotion) return;
    Animated.timing(scale, { toValue: to, duration: MOTION.press, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  };
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      onPressIn={() => animate(scaleTo)}
      onPressOut={() => animate(1)}
      style={hasOuterFlex}
    >
      <Animated.View
        style={[
          style,
          hasOuterFlex
            ? {
                flex: undefined,
                flexGrow: undefined,
                flexBasis: undefined,
                flexShrink: undefined,
                alignSelf: undefined,
              }
            : undefined,
          { transform: [{ scale }] },
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
  );
}

/** The one surface every panel shares. */
export function Card({
  children,
  style,
  padded = true,
  onPress,
  elevation = 'none',
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  padded?: boolean;
  onPress?: () => void;
  elevation?: keyof typeof ELEVATION;
}) {
  const { theme } = useAppTheme();
  const surface: ViewStyle = {
    backgroundColor: theme.card,
    borderRadius: RADIUS.lg,
    // Android does not clip children to a parent's rounded corners on its own;
    // without this a cover or gradient inside a card paints past the radius
    // (most visible in the light theme, where the card is white).
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    padding: padded ? SPACE.lg : 0,
    ...(ELEVATION[elevation] as ViewStyle),
  };
  if (onPress) {
    return (
      <PressableScale onPress={onPress} style={[surface, style]}>
        {children}
      </PressableScale>
    );
  }
  return <View style={[surface, style]}>{children}</View>;
}

/** Section title with an optional trailing action. */
export function SectionHeader({
  title,
  action,
  onAction,
  icon,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  const { theme } = useAppTheme();
  const { rowDir, alignStart } = useAppLang();
  return (
    <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', marginTop: SPACE.sm }}>
      <View style={{ flexDirection: rowDir, alignItems: 'center', gap: SPACE.sm }}>
        {icon ? <Ionicons name={icon} size={17} color={theme.accent} /> : null}
        <Text style={[typeStyle(TYPE.heading), { color: theme.fg, textAlign: alignStart }]}>{title}</Text>
      </View>
      {action ? (
        <PressableScale onPress={onAction} accessibilityLabel={action}>
          <Text style={[typeStyle(TYPE.micro), { color: theme.accent, paddingVertical: 6, paddingHorizontal: 4 }]}>{action}</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** Filter chip — the active one is filled, the rest are outlines. */
export function Chip({
  label,
  active,
  onPress,
  icon,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  const { theme } = useAppTheme();
  const { rowDir } = useAppLang();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityState={{ selected: Boolean(active) }}
    >
      <View
        style={{
          flexDirection: rowDir,
          alignItems: 'center',
          gap: 6,
          justifyContent: 'center',
          minHeight: 44,
          paddingHorizontal: SPACE.lg,
          borderRadius: RADIUS.pill,
          backgroundColor: active ? theme.accent : 'transparent',
          borderWidth: 1,
          borderColor: active ? theme.accent : theme.border,
        }}
      >
        {icon ? <Ionicons name={icon} size={13} color={active ? theme.onAccent : theme.muted} /> : null}
        <Text style={[typeStyle(TYPE.micro), { color: active ? theme.onAccent : theme.fg, fontFamily: FONT.semi }]}>{label}</Text>
      </View>
    </PressableScale>
  );
}

/** Round icon button used in headers and the player. */
export function IconButton({
  name,
  onPress,
  size = 44,
  iconSize = 19,
  tone = 'ghost',
  disabled,
  accessibilityLabel,
}: {
  name: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  size?: number;
  iconSize?: number;
  tone?: 'ghost' | 'solid' | 'accent';
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const { theme } = useAppTheme();
  const bg = tone === 'accent' ? theme.accent : tone === 'solid' ? theme.surfaceElevated : 'transparent';
  const fg = tone === 'accent' ? theme.onAccent : tone === 'solid' ? theme.fg : theme.fg;
  return (
    <PressableScale onPress={onPress} disabled={disabled} accessibilityLabel={accessibilityLabel}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: RADIUS.pill,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bg,
          borderWidth: tone === 'ghost' ? StyleSheet.hairlineWidth : 0,
          borderColor: theme.border,
          opacity: disabled ? 0.45 : 1,
        }}
      >
        <Ionicons name={name} size={iconSize} color={fg} />
      </View>
    </PressableScale>
  );
}

/** A labelled number, for the profile dashboard. */
export function StatTile({ value, label, icon }: { value: string; label: string; icon?: keyof typeof Ionicons.glyphMap }) {
  const { theme } = useAppTheme();
  const { rowDir, alignStart } = useAppLang();
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        paddingVertical: SPACE.md,
        paddingHorizontal: SPACE.md,
        borderRadius: RADIUS.md,
        backgroundColor: theme.surfaceElevated,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.border,
        gap: 2,
      }}
    >
      <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 5 }}>
        {icon ? <Ionicons name={icon} size={13} color={theme.accent} /> : null}
        <Text style={[typeStyle(TYPE.display), { fontSize: 20, lineHeight: 26, color: theme.fg, textAlign: alignStart }]}>{value}</Text>
      </View>
      <Text style={[typeStyle(TYPE.micro), { color: theme.muted, textAlign: alignStart }]}>{label}</Text>
    </View>
  );
}

/** Loading placeholder with a soft pulse. */
export function Skeleton({ height = 16, width = '100%', radius = RADIUS.xs }: { height?: number; width?: number | `${number}%`; radius?: number }) {
  const { theme } = useAppTheme();
  const reduceMotion = useReducedMotion();
  const pulse = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    if (reduceMotion) {
      pulse.setValue(0.6);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.85, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduceMotion]);
  return <Animated.View style={{ height, width, borderRadius: radius, backgroundColor: theme.surfaceElevated, opacity: pulse }} />;
}

/** Empty state that explains what to do next rather than only what is missing. */
export function EmptyState({
  icon = 'sparkles-outline',
  title,
  hint,
  action,
  onAction,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  title: string;
  hint?: string;
  action?: string;
  onAction?: () => void;
}) {
  const { theme } = useAppTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: SPACE.xxl, gap: SPACE.sm }}>
      <View
        style={{
          width: 56,
          height: 56,
          borderRadius: RADIUS.pill,
          backgroundColor: theme.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Ionicons name={icon} size={26} color={theme.accent} />
      </View>
      <Text style={[typeStyle(TYPE.bodyStrong), { color: theme.fg, textAlign: 'center' }]}>{title}</Text>
      {hint ? <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: 'center', maxWidth: 280 }]}>{hint}</Text> : null}
      {action ? (
        <PressableScale onPress={onAction}>
          <View style={{ marginTop: SPACE.xs, paddingHorizontal: SPACE.lg, paddingVertical: 9, borderRadius: RADIUS.pill, backgroundColor: theme.accent }}>
            <Text style={[typeStyle(TYPE.micro), { color: theme.onAccent, fontFamily: FONT.semi }]}>{action}</Text>
          </View>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** Small inline label. */
export function Badge({ label, tone = 'accent' }: { label: string; tone?: 'accent' | 'muted' }) {
  const { theme } = useAppTheme();
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2.5,
        borderRadius: RADIUS.xs,
        backgroundColor: tone === 'accent' ? theme.accentSoft : theme.surfaceElevated,
      }}
    >
      <Text style={[typeStyle(TYPE.micro), { color: tone === 'accent' ? theme.accent : theme.muted }]}>{label}</Text>
    </View>
  );
}

/** Horizontal rail with its own scroll, used by every home section. */
export function Rail({ children, gap = SPACE.md }: { children: React.ReactNode; gap?: number }) {
  const { rowDir } = useAppLang();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap, flexDirection: rowDir, paddingVertical: 2 }}
      style={{ marginHorizontal: -GUTTER, paddingHorizontal: GUTTER }}
    >
      {children}
    </ScrollView>
  );
}

/** A labelled slider-less progress line (player, downloads). */
export function ProgressBar({ value, height = 4, color }: { value: number; height?: number; color?: string }) {
  const { theme } = useAppTheme();
  return (
    <View style={{ height, borderRadius: height, backgroundColor: theme.surfaceElevated, overflow: 'hidden', position: 'relative' }}>
      {/* Logical start: right edge in RTL, left edge in LTR. */}
      <View
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          start: 0,
          width: `${Math.max(0, Math.min(1, value)) * 100}%`,
          height,
          borderRadius: height,
          backgroundColor: color ?? theme.accent,
        }}
      />
    </View>
  );
}

export function Spinner({ size = 'small' }: { size?: 'small' | 'large' }) {
  const { theme } = useAppTheme();
  return <ActivityIndicator size={size} color={theme.accent} />;
}

export { typeStyle };
export const ui = { Screen, Card, SectionHeader, Chip, IconButton, StatTile, Skeleton, EmptyState, Badge, Rail, ProgressBar, Spinner, PressableScale };
export type UIPalette = Theme;
