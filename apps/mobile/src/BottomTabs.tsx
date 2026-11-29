import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppLang } from './i18n';
import { useAppTheme, type Theme } from './theme';

export type MobileTab = 'home' | 'explore' | 'library' | 'podcasts' | 'social';

type IonName = React.ComponentProps<typeof Ionicons>['name'];

export function BottomTabs({
  active,
  onChange,
}: {
  active: MobileTab;
  onChange: (tab: MobileTab) => void;
}) {
  const { rowDir, m } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const tabs: Array<{ key: MobileTab; icon: IonName; activeIcon: IonName; label: string }> = [
    { key: 'home', icon: 'home-outline', activeIcon: 'home', label: m.tabHome },
    { key: 'explore', icon: 'search-outline', activeIcon: 'search', label: m.tabExplore },
    { key: 'library', icon: 'library-outline', activeIcon: 'library', label: m.tabLibrary },
    { key: 'podcasts', icon: 'mic-outline', activeIcon: 'mic', label: m.tabPodcasts },
    { key: 'social', icon: 'radio-outline', activeIcon: 'radio', label: m.tabProfile },
  ];

  return (
    <View style={[styles.bar, { flexDirection: rowDir }]}>
      {tabs.map((t) => {
        const isOn = active === t.key;
        return (
          <Pressable
            key={t.key}
            onPress={() => onChange(t.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: isOn }}
            style={styles.tab}
          >
            <Ionicons
              name={isOn ? t.activeIcon : t.icon}
              size={22}
              color={isOn ? theme.accent : theme.muted}
            />
            <Text style={[styles.label, isOn && styles.labelOn]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: theme.glass,
    borderTopWidth: 1,
    borderTopColor: theme.border,
    paddingTop: 8,
    paddingBottom: 14,
    paddingHorizontal: 8,
    justifyContent: 'space-around',
    alignItems: 'center',
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    gap: 3,
  },
  label: {
    fontSize: 11,
    color: theme.muted,
    fontWeight: '500',
  },
  labelOn: {
    color: theme.accent,
    fontWeight: '700',
  },
});
