/**
 * «هم‌نشین وب» prototype primitives — the mobile rendering of the CSS classes in
 * `prototype/mobile-ui/styles.css` and `screens.css`.
 *
 * Screens compose these so every tab shares one header rhythm, one row shape and
 * one chip/pill vocabulary. Colours come from the active theme; nothing here
 * introduces a mode-specific literal.
 */
import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from './Icon';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { useAppTheme } from '../theme';
import { FONT, GUTTER } from './tokens';

type IonName = keyof typeof Ionicons.glyphMap;

/** `.s-head` — big start-aligned title with an optional subtitle and trailing round buttons. */
export function ScreenHead({
  title,
  sub,
  onBack,
  actions,
}: {
  title: string;
  sub?: string;
  onBack?: () => void;
  actions?: React.ReactNode;
}) {
  const { theme } = useAppTheme();
  const { alignStart, isRTL } = useAppLang();
  return (
    <View style={styles.sHead}>
      <View style={styles.sHeadTitle}>
        <Text accessibilityRole="header" style={[styles.h1, { color: theme.fg, textAlign: alignStart }]} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={[styles.h1Sub, { color: theme.muted, textAlign: alignStart }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {actions || onBack ? (
        <View style={styles.headActions}>
          {actions}
          {onBack ? (
            <RoundBtn
              name={isRTL ? 'chevron-forward' : 'chevron-back'}
              onPress={onBack}
              accessibilityLabel={isRTL ? 'بازگشت' : 'Back'}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Compact visual button within a full-size touch target. */
export function RoundBtn({
  name,
  onPress,
  dot,
  accessibilityLabel,
  size = 36,
  iconSize = 17,
  active,
  disabled,
}: {
  name: IonName;
  onPress?: () => void;
  dot?: boolean;
  accessibilityLabel?: string;
  size?: number;
  iconSize?: number;
  active?: boolean;
  disabled?: boolean;
}) {
  const { theme } = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      accessibilityState={{ disabled, selected: active }}
      style={({ pressed }) => ({ minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center', opacity: disabled ? 0.45 : pressed ? 0.7 : 1 })}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: 13,
          borderWidth: 1,
          borderColor: active ? theme.accent : theme.border,
          backgroundColor: active ? theme.accentSoft : theme.card,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Ionicons name={name} size={iconSize} color={active ? theme.accentText : theme.fg} />
        {dot ? (
          <View
            style={{
              position: 'absolute',
              top: 6,
              end: 7,
              width: 7,
              height: 7,
              borderRadius: 999,
              backgroundColor: theme.accent,
              borderWidth: 1.5,
              borderColor: theme.card,
            }}
          />
        ) : null}
      </View>
    </Pressable>
  );
}

/** `.search-bar` as a pressable entry point. */
export function SearchBarBtn({
  placeholder,
  onPress,
  onClear,
  accessibilityLabel,
}: {
  placeholder: string;
  onPress?: () => void;
  onClear?: () => void;
  accessibilityLabel?: string;
}) {
  const { theme } = useAppTheme();
  const { alignStart, isRTL } = useAppLang();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? placeholder}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        minHeight: 48,
        paddingHorizontal: 13,
        borderRadius: 18,
        backgroundColor: theme.card,
        borderWidth: 1,
        borderColor: theme.border,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <Ionicons name="search-outline" size={16} color={theme.muted} />
      <Text style={[styles.searchText, { color: theme.muted, textAlign: alignStart }]} numberOfLines={1}>
        {placeholder}
      </Text>
      {onClear ? (
        <Pressable onPress={onClear} hitSlop={8} accessibilityLabel={isRTL ? 'پاک کردن جستجو' : 'Clear search'}>
          <Ionicons name="close-circle" size={17} color={theme.muted} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

/** `.chips-row` — horizontally scrolling filter chips. */
export function ChipRow({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={[{ marginHorizontal: -GUTTER }, style]}
      contentContainerStyle={{ flexGrow: 1, gap: 6, paddingHorizontal: GUTTER, paddingVertical: 2, alignItems: 'center' }}
    >
      {children}
    </ScrollView>
  );
}

/** `.chip` — the active one is soft-accent with accent text. */
export function FilterChip({
  label,
  active,
  onPress,
  icon,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  icon?: IonName;
}) {
  const { theme } = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: Boolean(active) }}
      accessibilityLabel={label}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        minHeight: 48,
        paddingHorizontal: 12,
        borderRadius: 16,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: active ? theme.accent : theme.border,
        backgroundColor: active ? theme.accentSoft : theme.card,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      {icon || active ? <Ionicons name={icon ?? 'checkmark'} size={15} color={active ? theme.accentText : theme.muted} /> : null}
      <Text style={[styles.chipText, { color: active ? theme.accentText : theme.muted }]}>{label}</Text>
    </Pressable>
  );
}

/** `.sec-row` — section heading with a trailing action or count. */
export function SecRow({
  title,
  action,
  onAction,
  trailing,
  style,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
  trailing?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useAppTheme();
  const { alignStart, isRTL } = useAppLang();
  return (
    <View style={[styles.secRow, style]}>
      <Text accessibilityRole="header" style={[styles.secTitle, { color: theme.fg, textAlign: alignStart }]} numberOfLines={1}>
        {title}
      </Text>
      {action && onAction ? (
        <Pressable
          onPress={onAction}
          accessibilityRole="button"
          accessibilityLabel={action}
          style={({ pressed }) => ({ minHeight: 48, minWidth: 48, flexDirection: 'row', alignItems: 'center', gap: 2, opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={[styles.seeAll, { color: theme.accentText }]}>{action}</Text>
          <Ionicons name={isRTL ? 'chevron-back' : 'chevron-forward'} size={13} color={theme.accentText} />
        </Pressable>
      ) : trailing ? (
        <Text style={[styles.secTrailing, { color: theme.muted }]}>{trailing}</Text>
      ) : null}
    </View>
  );
}

/** `.row-item` — cover + title/sub + trailing node (duration text, play/check icon or chevron). */
export function RowItem({
  uri,
  size = 48,
  radius = 13,
  title,
  sub,
  end,
  endIcon,
  endTone = 'muted',
  onPress,
  onLongPress,
  trailing,
  accessibilityLabel,
  style,
}: {
  uri?: string | null;
  size?: number;
  radius?: number;
  title: string;
  sub?: string;
  end?: string;
  endIcon?: IonName;
  endTone?: 'muted' | 'accent';
  onPress?: () => void;
  onLongPress?: () => void;
  trailing?: React.ReactNode;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  const endColor = endTone === 'accent' ? theme.accentText : theme.muted;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      style={({ pressed }) => [
        styles.rowItem,
        { backgroundColor: pressed ? theme.surfaceElevated : 'transparent' },
        style as ViewStyle,
      ]}
    >
      <CoverArt uri={uri} size={size} radius={radius} />
      <View style={styles.rowMain}>
        <Text style={[styles.rowTitle, { color: theme.fg, textAlign: alignStart }]} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={[styles.rowSub, { color: theme.muted, textAlign: alignStart }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {trailing ??
        (endIcon ? (
          <Ionicons name={endIcon} size={15} color={endColor} />
        ) : end ? (
          <Text style={[styles.rowEnd, { color: endColor }]}>{end}</Text>
        ) : null)}
    </Pressable>
  );
}

/** `.rail-card` — 118px vertical cover card for horizontal rails. */
export function RailItem({
  uri,
  title,
  sub,
  onPress,
  active,
  width = 118,
}: {
  uri?: string | null;
  title: string;
  sub?: string;
  onPress?: () => void;
  active?: boolean;
  width?: number;
}) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      style={({ pressed }) => ({ width, gap: 6, opacity: pressed ? 0.75 : 1 })}
    >
      <View
        style={{
          borderRadius: 13,
          borderWidth: active ? 1.5 : 1,
          borderColor: active ? theme.accent : theme.border,
          overflow: 'hidden',
        }}
      >
        <CoverArt uri={uri} size={width} radius={12} />
      </View>
      <Text style={[styles.railTitle, { color: theme.fg, textAlign: alignStart }]} numberOfLines={1}>
        {title}
      </Text>
      {sub ? (
        <Text style={[styles.railSub, { color: theme.muted, textAlign: alignStart, marginTop: -4 }]} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** `.artist-chip` — round 66px avatar with name and listener count. */
export function ArtistPill({
  uri,
  name,
  sub,
  onPress,
}: {
  uri?: string | null;
  name: string;
  sub?: string;
  onPress?: () => void;
}) {
  const { theme } = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={name}
      style={({ pressed }) => ({ width: 74, alignItems: 'center', gap: 5, opacity: pressed ? 0.75 : 1 })}
    >
      <View
        style={{
          width: 66,
          height: 66,
          borderRadius: 999,
          borderWidth: 2,
          borderColor: theme.border,
          padding: 2,
        }}
      >
        <CoverArt uri={uri} size={58} radius={29} />
      </View>
      <Text style={[styles.artistName, { color: theme.fg }]} numberOfLines={1}>
        {name}
      </Text>
      {sub ? (
        <Text style={[styles.artistSub, { color: theme.muted }]} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** `.pl-item` — bordered row card (46px cover + main + chevron/trailing). */
export function PLItem({
  uri,
  title,
  sub,
  onPress,
  trailing,
  icon,
  accessibilityLabel,
}: {
  uri?: string | null;
  title: string;
  sub?: string;
  onPress?: () => void;
  trailing?: React.ReactNode;
  icon?: IonName;
  accessibilityLabel?: string;
}) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      style={({ pressed }) => [
        styles.plItem,
        { backgroundColor: pressed ? theme.surfaceElevated : theme.card, borderColor: theme.border },
      ]}
    >
      <CoverArt uri={uri} size={46} radius={10} />
      <View style={styles.rowMain}>
        <Text style={[styles.plTitle, { color: theme.fg, textAlign: alignStart }]} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={[styles.plSub, { color: theme.muted, textAlign: alignStart }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {trailing ??
        (icon ? <Ionicons name={icon} size={15} color={theme.muted} /> : null)}
    </Pressable>
  );
}

/** `.btn` — pill button. `primary` is the light play pill, `ghost` is the surface pill. */
export function ActionBtn({
  label,
  icon,
  iconEnd,
  onPress,
  variant = 'primary',
  small,
  block,
  disabled,
  style,
  accessibilityLabel,
}: {
  label?: string;
  icon?: IonName;
  iconEnd?: IonName;
  onPress?: () => void;
  variant?: 'primary' | 'accent' | 'ghost' | 'danger' | 'text';
  small?: boolean;
  block?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const { theme } = useAppTheme();
  const bg =
    variant === 'primary'
      ? theme.fg
      : variant === 'accent'
        ? theme.accent
        : variant === 'danger'
          ? theme.danger
          : variant === 'text'
            ? 'transparent'
            : theme.card;
  const fg =
    variant === 'primary'
      ? theme.bg
      : variant === 'accent'
        ? theme.onAccent
        : variant === 'danger'
          ? theme.onAccent
          : variant === 'text'
            ? theme.accentText
            : theme.fg;
  const padH = small ? 12 : 16;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 7,
          minHeight: 48,
          minWidth: 48,
          paddingHorizontal: variant === 'text' ? 8 : padH,
          borderRadius: 16,
          backgroundColor: bg,
          borderWidth: variant === 'ghost' ? 1 : 0,
          borderColor: theme.border,
          opacity: disabled ? 0.42 : pressed ? 0.82 : 1,
          alignSelf: block ? 'stretch' : 'auto',
        },
        block ? { width: '100%' } : null,
        style as ViewStyle,
      ]}
    >
      {icon ? <Ionicons name={icon} size={small ? 14 : 16} color={fg} /> : null}
      {label ? (
        <Text
          style={{
            fontFamily: FONT.bold,
            fontSize: small ? 11 : 12.5,
            color: fg,
          }}
          numberOfLines={1}
        >
          {label}
        </Text>
      ) : null}
      {iconEnd ? <Ionicons name={iconEnd} size={small ? 14 : 16} color={fg} /> : null}
    </Pressable>
  );
}

/** `.badge` — small pill label. */
export function Pill({
  label,
  tone = 'accent',
  icon,
}: {
  label: string;
  tone?: 'accent' | 'neutral' | 'ok';
  icon?: IonName;
}) {
  const { theme } = useAppTheme();
  const bg = tone === 'accent' ? theme.accentSoft : tone === 'ok' ? theme.accentSoft : theme.surfaceElevated;
  const fg = tone === 'neutral' ? theme.muted : theme.accentText;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        alignSelf: 'flex-start',
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: bg,
        borderWidth: 1,
        borderColor: tone === 'neutral' ? theme.border : theme.accent,
      }}
    >
      {icon ? <Ionicons name={icon} size={10} color={fg} /> : null}
      <Text style={{ fontFamily: FONT.bold, fontSize: 10, color: fg }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** `.card` — bordered surface panel (radius 14). */
export function CardBox({
  children,
  style,
  padded = true,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  padded?: boolean;
}) {
  const { theme } = useAppTheme();
  return (
    <View
      style={[
        {
          backgroundColor: theme.card,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.border,
          padding: padded ? 14 : 0,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** `.switch` — 42×24 toggle with an accessible 44px hit area. */
export function Toggle({
  on,
  onChange,
  accessibilityLabel,
  disabled,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const { theme } = useAppTheme();
  return (
    <Pressable
      onPress={() => onChange(!on)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled: Boolean(disabled) }}
      accessibilityLabel={accessibilityLabel}
      hitSlop={10}
      style={{ opacity: disabled ? 0.45 : 1 }}
    >
      <View
        style={{
          width: 42,
          height: 24,
          borderRadius: 999,
          backgroundColor: on ? theme.accent : theme.border,
          padding: 3,
          alignItems: on ? 'flex-end' : 'flex-start',
          justifyContent: 'center',
        }}
      >
        <View style={{ width: 18, height: 18, borderRadius: 999, backgroundColor: theme.onAccent }} />
      </View>
    </Pressable>
  );
}

/** `.set-list` — grouped settings card wrapper. */
export function SetList({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const { theme } = useAppTheme();
  return (
    <View
      style={[
        {
          borderRadius: 15,
          backgroundColor: theme.card,
          borderWidth: 1,
          borderColor: theme.border,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** `.set-row` — one grouped settings row: icon + label/sub + value/control. */
export function SetRow({
  icon,
  title,
  sub,
  value,
  valueTone,
  onPress,
  right,
  danger,
  last,
  accessibilityLabel,
}: {
  icon?: IonName;
  title: string;
  sub?: string;
  value?: string;
  valueTone?: boolean;
  onPress?: () => void;
  right?: React.ReactNode;
  danger?: boolean;
  last?: boolean;
  accessibilityLabel?: string;
}) {
  const { theme } = useAppTheme();
  const { alignStart, isRTL } = useAppLang();
  const row = (
    <>
      <View style={styles.setLabel}>
        {icon ? <Ionicons name={icon} size={17} color={danger ? theme.danger : theme.muted} /> : null}
        <View style={styles.rowMain}>
          <Text
            style={[
              styles.setTitle,
              { color: danger ? theme.danger : theme.fg, textAlign: alignStart },
            ]}
            numberOfLines={1}
          >
            {title}
          </Text>
          {sub ? (
            <Text style={[styles.setSub, { color: theme.muted, textAlign: alignStart }]} numberOfLines={2}>
              {sub}
            </Text>
          ) : null}
        </View>
      </View>
      {right ??
        (value !== undefined ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={[styles.setValue, { color: valueTone === false ? theme.muted : theme.accentText }]}>
              {value}
            </Text>
            <Ionicons
              name={isRTL ? 'chevron-back' : 'chevron-forward'}
              size={14}
              color={theme.muted}
            />
          </View>
        ) : onPress ? (
          <Ionicons name={isRTL ? 'chevron-back' : 'chevron-forward'} size={14} color={theme.muted} />
        ) : null)}
    </>
  );
  const base = [styles.setRow, { borderBottomColor: theme.border, borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth }];
  if (!onPress) return <View style={base}>{row}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      style={({ pressed }) => [
        base,
        { backgroundColor: pressed ? theme.surfaceElevated : 'transparent' },
      ]}
    >
      {row}
    </Pressable>
  );
}

export const protoText = {
  h1: { fontFamily: FONT.black, fontSize: 20, lineHeight: 27 } as TextStyle,
  h2: { fontFamily: FONT.bold, fontSize: 14, lineHeight: 20 } as TextStyle,
  small: { fontFamily: FONT.regular, fontSize: 11, lineHeight: 17 } as TextStyle,
  tiny: { fontFamily: FONT.regular, fontSize: 10, lineHeight: 15 } as TextStyle,
  muted: { fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16 } as TextStyle,
};

const styles = StyleSheet.create({
  sHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 4 },
  sHeadTitle: { flex: 1, minWidth: 0 },
  h1: { fontFamily: FONT.black, fontSize: 23, lineHeight: 33 },
  h1Sub: { fontFamily: FONT.regular, fontSize: 12, lineHeight: 19, marginTop: 1 },
  headActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  searchText: { flex: 1, fontFamily: FONT.regular, fontSize: 12.5 },
  chipText: { fontFamily: FONT.bold, fontSize: 12 },
  secRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  secTitle: { fontFamily: FONT.bold, fontSize: 17, lineHeight: 25, flexShrink: 1 },
  seeAll: { fontFamily: FONT.semi, fontSize: 11 },
  secTrailing: { fontFamily: FONT.regular, fontSize: 10 },
  rowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 10,
    minHeight: 58,
  },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontFamily: FONT.semi, fontSize: 14, lineHeight: 21 },
  rowSub: { fontFamily: FONT.regular, fontSize: 12, lineHeight: 18 },
  rowEnd: { fontFamily: FONT.medium, fontSize: 10.5, fontVariant: ['tabular-nums'] },
  railTitle: { fontFamily: FONT.bold, fontSize: 11.5, lineHeight: 17 },
  railSub: { fontFamily: FONT.regular, fontSize: 10, lineHeight: 15 },
  artistName: { fontFamily: FONT.semi, fontSize: 10.5, textAlign: 'center' },
  artistSub: { fontFamily: FONT.regular, fontSize: 9.5, textAlign: 'center', marginTop: -3 },
  plItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 13,
    borderWidth: 1,
    minHeight: 62,
  },
  plTitle: { fontFamily: FONT.semi, fontSize: 12.5, lineHeight: 18 },
  plSub: { fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, marginTop: 1 },
  setLabel: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  setTitle: { fontFamily: FONT.medium, fontSize: 12.5, lineHeight: 18 },
  setSub: { fontFamily: FONT.regular, fontSize: 10, lineHeight: 15, marginTop: 1 },
  setValue: { fontFamily: FONT.semi, fontSize: 11 },
  setRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    minHeight: 48,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
});
