/**
 * App-startup RTL bootstrap.
 *
 * Importing this module has no side effects: the direction work happens only
 * when `bootstrapRTL()` is called from the root component's mount effect. That
 * keeps hot reload and tests deterministic (no reload on import).
 */
import { I18nManager, Platform } from 'react-native';
import { LOCALE } from './strings';

let bootstrapped = false;

export function bootstrapRTL(): void {
  if (bootstrapped) return;
  bootstrapped = true;

  I18nManager.allowRTL(true);

  // Web applies the document direction immediately; no reload is needed there.
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    document.documentElement.dir = 'rtl';
    // Use the app locale instead of a hard-coded 'fa' literal.
    document.documentElement.lang = LOCALE;
    return;
  }

  if (I18nManager.isRTL) return;
  // Set RTL preference for subsequent launches without forcing an immediate
  // native reload inside Expo Go (which can loop on the splash screen).
  I18nManager.forceRTL(true);
}
