import * as ImagePicker from 'expo-image-picker';
import { Linking, Platform } from 'react-native';
import { debugLog } from '@/lib/debugLog';

export type MediaPickResult =
  | { status: 'picked'; asset: ImagePicker.ImagePickerAsset }
  | { status: 'cancelled' }
  | { status: 'permission_denied'; canAskAgain: boolean }
  | { status: 'error'; message: string; needsRestart?: true };

const GALLERY_OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1, exif: false };

/** Two launches closer together than this are a double tap on one button. */
const DOUBLE_TAP_MS = 2000;

/** The picker that has not answered yet; null when none is open. */
let open: { since: number; answer: Promise<ImagePicker.ImagePickerResult> } | null = null;

/**
 * Android can drop the answer when it rebuilds the page of the app under the picker. The library
 * then calls the next launch cancelled without opening anything, and is free again after that one.
 */
async function launch(answerWasLost: boolean): Promise<ImagePicker.ImagePickerResult> {
  const result = await ImagePicker.launchImageLibraryAsync(GALLERY_OPTIONS);
  return answerWasLost && result.canceled
    ? ImagePicker.launchImageLibraryAsync(GALLERY_OPTIONS)
    : result;
}

/** The second tap of a double tap waits for the picker of the first and gets the same photo. */
function launchGallery(): Promise<ImagePicker.ImagePickerResult> {
  if (open && Math.abs(Date.now() - open.since) <= DOUBLE_TAP_MS) return open.answer;
  const mine = { since: Date.now(), answer: launch(open !== null) };
  open = mine;
  const answered = () => {
    if (open === mine) open = null;
  };
  mine.answer.then(answered, answered);
  return mine.answer;
}

/**
 * Open the system photo picker. It hands over only the photo the user chooses, so no media
 * library permission is asked for (and none is declared): a user who would decline it is not
 * blocked from the gallery. Never returns `permission_denied`.
 * Camera capture uses the in-app CameraView route; gallery uses this helper.
 */
export async function pickImageFromGallery(): Promise<MediaPickResult> {
  try {
    debugLog('[pickMedia] launchImageLibraryAsync called');
    const result = await launchGallery();

    if (result.canceled || !result.assets?.[0]) {
      debugLog('[pickMedia] launchImageLibraryAsync result=cancelled');
      return { status: 'cancelled' };
    }

    debugLog('[pickMedia] launchImageLibraryAsync result=success');
    return { status: 'picked', asset: result.assets[0] };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'gallery_failed';
    debugLog('[pickMedia] launchImageLibraryAsync result=error');
    console.warn('[share] gallery pick failed', Platform.OS, message);
    // After Android rebuilt the page (another text size, for one) the library cannot open the
    // picker any more until the app starts again; a second try does not help.
    return message.includes('unregistered ActivityResultLauncher')
      ? { status: 'error', message, needsRestart: true }
      : { status: 'error', message };
  }
}

/**
 * The photo chosen in the gallery while Android had ended the app under it; null when there is
 * none. The system hands it over once. On Android 16 the library handed nothing over (tried
 * 2026-12-23); the person then has to choose the photo again.
 */
export async function takeLostGalleryPick(): Promise<MediaPickResult | null> {
  try {
    const result = await ImagePicker.getPendingResultAsync();
    if (!result || !('assets' in result) || result.canceled || !result.assets?.[0]) {
      return null;
    }
    return { status: 'picked', asset: result.assets[0] };
  } catch (error) {
    console.warn('[share] reading the lost gallery pick failed', error);
    return null;
  }
}

/** Optional camera picker path for diagnostics (share flow prefers CameraView). */
export async function pickImageFromCamera(): Promise<MediaPickResult> {
  try {
    debugLog('[pickMedia] camera permission request started');
    const current = await ImagePicker.getCameraPermissionsAsync();
    let granted = current.granted;
    let canAskAgain = current.canAskAgain;

    if (!granted) {
      const requested = await ImagePicker.requestCameraPermissionsAsync();
      granted = requested.granted;
      canAskAgain = requested.canAskAgain;
    }

    debugLog(`[pickMedia] camera permission result=${granted ? 'granted' : 'denied'}`);

    if (!granted) {
      return { status: 'permission_denied', canAskAgain };
    }

    debugLog('[pickMedia] launchCameraAsync called');
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      quality: 1,
      exif: false,
    });

    if (result.canceled || !result.assets?.[0]) {
      debugLog('[pickMedia] launchCameraAsync result=cancelled');
      return { status: 'cancelled' };
    }

    debugLog('[pickMedia] launchCameraAsync result=success');
    return { status: 'picked', asset: result.assets[0] };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'camera_failed';
    debugLog('[pickMedia] launchCameraAsync result=error');
    console.warn('[share] camera pick failed', Platform.OS, message);
    return { status: 'error', message };
  }
}

export async function openAppSettings(): Promise<void> {
  try {
    await Linking.openSettings();
  } catch (error) {
    console.warn('[share] openSettings failed', error);
  }
}
