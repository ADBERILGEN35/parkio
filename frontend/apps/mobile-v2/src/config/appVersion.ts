import * as Application from 'expo-application';
import Constants from 'expo-constants';

/**
 * The installed build's version. The store version is owned by the native project
 * (`android/app/build.gradle`, NATIVE-BUILD.md) and differs from `app.json`, so `expoConfig.version`
 * would show `app.json`'s value on every build. expo-constants no longer exposes the native
 * version in this SDK; expo-application does. `app.json` answers only where the platform has no
 * native version (web).
 */
export function installedAppVersion(): { version: string | null; build: string | null } {
  return {
    version: Application.nativeApplicationVersion || Constants.expoConfig?.version || null,
    build: Application.nativeBuildVersion || null,
  };
}
