/**
 * Shown when EXPO_PUBLIC_API_URL was not set at bundle time.
 *
 * There is no in-app server-address editor to reopen: config.ts reads a static
 * EXPO_PUBLIC_* value (Expo inlines it at build time) and has no runtime
 * override. Rather than a dead-end message, this screen exposes the exact
 * setup steps as an expandable, accessible control. If a runtime override is
 * added later, this is the place to add the "edit address" button.
 */
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { MOBILE_STRINGS } from './strings';
import { s } from './styles';

export function SetupScreen() {
  const [showHelp, setShowHelp] = useState(false);
  return (
    <View style={s.center}>
      <StatusBar style="light" />
      <Text style={s.logo}>{MOBILE_STRINGS.notConfigured}</Text>
      <Text style={s.artist}>{MOBILE_STRINGS.notConfiguredHint}</Text>
      <Pressable
        accessibilityLabel={MOBILE_STRINGS.setupHelp}
        accessibilityRole="button"
        onPress={() => setShowHelp((visible) => !visible)}
      >
        <Text style={s.link}>{MOBILE_STRINGS.setupHelp} {showHelp ? '▴' : '▾'}</Text>
      </Pressable>
      {showHelp && (
        <View>
          <Text style={s.setupHint}>{MOBILE_STRINGS.setupStep1}</Text>
          <Text style={s.setupHint}>{MOBILE_STRINGS.setupStep2}</Text>
          <Text style={s.setupHint}>{MOBILE_STRINGS.setupStep3}</Text>
        </View>
      )}
    </View>
  );
}
