/**
 * Single source of truth for the mobile app version.
 * Reads directly from `apps/mobile/app.json` so updating `app.json` updates
 * Android Gradle, Settings UI, in-app update checks, and API defaults at once.
 */
import appConfig from '../app.json';

export const APP_VERSION_NAME: string = appConfig.expo.version;
export const APP_VERSION_CODE: number = appConfig.expo.android.versionCode;
