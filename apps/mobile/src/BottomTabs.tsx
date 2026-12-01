import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { FONT, RADIUS, SPACE, TYPE } from './ui/tokens';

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
  const tabs: Array<{ key: MobileTab; icon: IonName; activeIcon: IonName; label: string }> = [
    { key: 'home', icon: 'home-outline', activeIcon: 'home', label: m.tabHome },
    { key: 'explore', icon: 'compass-outline', activeIcon: 'compass', label: m.tabExplore },
    { key: 'library', icon: 'albums-outline', activeIcon: 'albums', label: m.tabLibrary },
    { key: 'podcasts', icon: 'mic-outline', activeIcon: 'mic', label: m.tabPodcasts },
    { key: 'social', icon: 'person-circle-outline', activeIcon: 'person-circle', label: m.tabProfile },
  ];

  return (
    <View style={{ paddingHorizontal: SPACE.md, paddingBottom: 6 }}>
      <View
        style={{
          flexDirection: rowDir,
          backgroundColor: theme.glass,
          borderRadius: RADIUS.xl,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.border,
          paddingVertical: 6,
          paddingHorizontal: 4,
          shadowColor: '#000',
          shadowOpacity: 0.28,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 10 },
          elevation: 18,
        }}
      >
        {tabs.map((t) => {
          const isOn = active === t.key;
          return (
            <Pressable
              key={t.key}
              onPress={() => onChange(t.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: isOn }}
              accessibilityLabel={t.label}
              style={{ flex: 1, alignItems: 'center', paddingVertical: 6, gap: 3 }}
            >
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 4,
                  borderRadius: RADIUS.pill,
                  backgroundColor: isOn ? theme.accentSoft : 'transparent',
                }}
              >
                <Ionicons name={isOn ? t.activeIcon : t.icon} size={21} color={isOn ? theme.accent : theme.muted} />
              </View>
              <Text
                numberOfLines={1}
                style={{
                  fontFamily: isOn ? FONT.semi : FONT.regular,
                  fontSize: TYPE.micro.fontSize,
                  color: isOn ? theme.accent : theme.muted,
                }}
              >
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
