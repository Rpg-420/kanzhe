import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './ui/Icon';
import { useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { PressableScale } from './ui';
import { FONT, safeBottomInset } from './ui/tokens';

export type MobileTab = 'home' | 'explore' | 'library' | 'podcasts' | 'social';

type IonName = React.ComponentProps<typeof Ionicons>['name'];

/**
 * The five-tab navigation bar — the prototype's flat `.tabs` row:
 * muted outline glyphs, an accent text + 3px top marker for the active tab,
 * and a hairline border above. Every target clears the 44px touch minimum.
 */
export function BottomTabs({
  active,
  onChange,
}: {
  active: MobileTab;
  onChange: (tab: MobileTab) => void;
}) {
  const { m } = useAppLang();
  const { theme } = useAppTheme();
  const tabs: Array<{ key: MobileTab; icon: IonName; activeIcon: IonName; label: string }> = [
    { key: 'home', icon: 'home-outline', activeIcon: 'home', label: m.tabHome },
    { key: 'explore', icon: 'compass-outline', activeIcon: 'compass', label: m.tabExplore },
    { key: 'library', icon: 'albums-outline', activeIcon: 'albums', label: m.tabLibrary },
    { key: 'podcasts', icon: 'mic-outline', activeIcon: 'mic', label: m.tabPodcasts },
    { key: 'social', icon: 'person-circle-outline', activeIcon: 'person-circle', label: m.tabProfile },
  ];

  return (
    <View
      style={[
        styles.dock,
        { borderTopColor: theme.border, paddingBottom: safeBottomInset(2) },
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
            <View style={[styles.marker, { backgroundColor: isOn ? theme.accent : 'transparent' }]} />
            <Ionicons
              name={isOn ? t.activeIcon : t.icon}
              size={20}
              color={isOn ? theme.accent : theme.muted}
            />
            <Text
              numberOfLines={1}
              style={[
                styles.tabLabel,
                { color: isOn ? theme.accentText : theme.muted, fontFamily: isOn ? FONT.semi : FONT.medium },
              ]}
            >
              {t.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    flexDirection: 'row',
    paddingHorizontal: 2,
    paddingTop: 5,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    paddingTop: 3,
    paddingBottom: 2,
    gap: 1,
  },
  marker: {
    position: 'absolute',
    top: 0,
    width: 20,
    height: 3,
    borderRadius: 999,
  },
  tabLabel: {
    fontSize: 9.5,
    textAlign: 'center',
  },
});
