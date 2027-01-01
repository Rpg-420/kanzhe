import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from './ui/Icon';
import { useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { PressableScale } from './ui';
import { FONT, safeBottomInset } from './ui/tokens';

export type MobileTab = 'home' | 'explore' | 'library' | 'podcasts' | 'social';

type IonName = React.ComponentProps<typeof Ionicons>['name'];

/** Inset dock with a filled active destination and stable tab widths. */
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
        { paddingBottom: safeBottomInset(6) },
      ]}
    >
      <View style={[styles.tray, { backgroundColor: theme.card, borderColor: theme.border }]}>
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
              style={[styles.tab, isOn && { backgroundColor: theme.accentSoft }]}
            >
              <Ionicons
                name={isOn ? t.activeIcon : t.icon}
                size={22}
                color={isOn ? theme.accentText : theme.muted}
              />
              <Text
                numberOfLines={2}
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
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    paddingHorizontal: 10,
  },
  tray: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 4,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 56,
    paddingVertical: 5,
    borderRadius: 20,
    gap: 2,
  },
  tabLabel: {
    fontSize: 11,
    textAlign: 'center',
  },
});
