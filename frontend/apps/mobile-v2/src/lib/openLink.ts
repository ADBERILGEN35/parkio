import * as Linking from 'expo-linking';

/** Opens an address outside the app. Resolves false when nothing on the phone could open it. */
export async function openLink(url: string): Promise<boolean> {
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}
