import { requireOptionalNativeModule } from 'expo';
import Constants from 'expo-constants';

interface ApplicationModule {
  nativeApplicationVersion?: string | null;
  nativeBuildVersion?: string | null;
}

/**
 * The installed build's version. The store version is owned by the native project
 * (`android/app/build.gradle`, NATIVE-BUILD.md) and differs from `app.json`, so `expoConfig.version`
 * would show `app.json`'s value on every build. The native application module ships with the app
 * already (expo-notifications uses it); where it is missing (tests, web) `app.json` is the answer.
 */
export function installedAppVersion(): { version: string | null; build: string | null } {
  const application = requireOptionalNativeModule<ApplicationModule>('ExpoApplication');
  const fallback = Constants.expoConfig?.version ?? null;
  return {
    version: application?.nativeApplicationVersion || fallback,
    build: application?.nativeBuildVersion || null,
  };
}
