import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppLang } from './i18n';
import { TOUCH_TARGET, useAppTheme } from './theme';
import { PressableScale } from './ui';
import { ELEVATION, FONT, RADIUS, SPACE, TYPE, typeStyle, safeBottomInset } from './ui/tokens';

export type MobileTab = 'home' | 'explore' | 'library' | 'podcasts' | 'social';

type IonName = React.ComponentProps<typeof Ionicons>['name'];

/**
 * The five-tab navigation bar.
 *
 * One consistent system: the active tab is filled with the accent, the inactive
 * ones are muted with an outline glyph, and every target is at least 48px tall so
 * a thumb lands on it without aiming. The bar floats on its own elevation layer
 * so it never reads as part of the mini player docked above it.
 */
export function BottomTabs({
  active,
  onChange,
}: {
  active: MobileTab;
  onChange: (tab: MobileTab) => void;
}) {
  const { rowDir, m } = useAppLang();
  const { theme } = useAppTheme();
  const tabs: Array<{ key: MobileTab; icon: IonName; activeIcon: IonName; label: string }> = [
    { key: 'home', icon: 'home-outline', activeIcon: 'home', label: m.tabHome },
    { key: 'explore', icon: 'compass-outline', activeIcon: 'compass', label: m.tabExplore },
    { key: 'library', icon: 'albums-outline', activeIcon: 'albums', label: m.tabLibrary },
    { key: 'podcasts', icon: 'mic-outline', activeIcon: 'mic', label: m.tabPodcasts },
    { key: 'social', icon: 'person-circle-outline', activeIcon: 'person-circle', label: m.tabProfile },
  ];

  return (
    <View style={[styles.dock, { paddingBottom: safeBottomInset(SPACE.xs) }]}>
      <View
        style={[
          styles.bar,
          {
            flexDirection: rowDir,
            backgroundColor: theme.glass,
            borderColor: theme.border,
          },
        ]}
      >
        {tabs.map((t) => {
          const isOn = active === t.key;
          return (
            <PressableScale
              key={t.key}
              onPress={() => onChange(t.key)}
              accessibilityRole="tab"
              accessibilityLabel={t.label}
              accessibilityState={{ selected: isOn }}
              scaleTo={0.94}
              style={styles.tab}
            >
              <View
                style={[styles.tabGlyph, { backgroundColor: isOn ? theme.accentSoft : 'transparent' }]}
              >
                <Ionicons
                  name={isOn ? t.activeIcon : t.icon}
                  size={22}
                  color={isOn ? theme.accent : theme.muted}
                />
              </View>
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  typeStyle(TYPE.micro),
                  { color: isOn ? theme.accent : theme.muted, fontFamily: isOn ? FONT.bold : FONT.regular },
                ]}
              >
                {t.label}
              </Text>
              <View style={[styles.tabMarker, { backgroundColor: theme.accent, opacity: isOn ? 1 : 0 }]} />
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    paddingHorizontal: SPACE.md,
    paddingTop: SPACE.xs,
  },
  bar: {
    borderRadius: RADIUS.xl,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: SPACE.xs,
    paddingHorizontal: SPACE.xs,
    ...(ELEVATION.floating as object),
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: TOUCH_TARGET,
    paddingVertical: SPACE.xxs,
    gap: SPACE.xxs,
  },
  tabGlyph: {
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xxs,
    borderRadius: RADIUS.pill,
  },
  tabLabel: {
    textAlign: 'center',
  },
  tabMarker: {
    width: 14,
    height: 3,
    borderRadius: RADIUS.pill,
    marginTop: 1,
  },
});
