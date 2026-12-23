jest.mock('expo-image-picker', () => ({
  getMediaLibraryPermissionsAsync: jest.fn(),
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));

import * as ImagePicker from 'expo-image-picker';
import { pickImageFromGallery } from '../pickMedia';

const getPerm = ImagePicker.getMediaLibraryPermissionsAsync as jest.Mock;
const requestPerm = ImagePicker.requestMediaLibraryPermissionsAsync as jest.Mock;
const launch = ImagePicker.launchImageLibraryAsync as jest.Mock;

describe('pickImageFromGallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // The system photo picker hands over only the photo the user chooses: no library permission is
  // asked for, so a user who declined it is not blocked from the gallery.
  it('opens the system picker without asking for the media library permission', async () => {
    getPerm.mockResolvedValue({ granted: false, canAskAgain: false });
    requestPerm.mockResolvedValue({ granted: false, canAskAgain: false });
    launch.mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file://a.jpg', width: 100, height: 100 }],
    });

    await expect(pickImageFromGallery()).resolves.toEqual({
      status: 'picked',
      asset: { uri: 'file://a.jpg', width: 100, height: 100 },
    });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(getPerm).not.toHaveBeenCalled();
    expect(requestPerm).not.toHaveBeenCalled();
  });

  it('returns cancelled when the user dismisses the picker', async () => {
    launch.mockResolvedValue({ canceled: true, assets: [] });

    await expect(pickImageFromGallery()).resolves.toEqual({ status: 'cancelled' });
  });

  it('surfaces picker failures as error results', async () => {
    launch.mockRejectedValue(new Error('picker boom'));

    await expect(pickImageFromGallery()).resolves.toEqual({
      status: 'error',
      message: 'picker boom',
    });
  });

  it('says that only a restart helps when Android has rebuilt the page of the app', async () => {
    launch.mockRejectedValue(
      new Error(
        "Call to function 'ExponentImagePicker.launchImageLibraryAsync' has been rejected.\n→ Caused by: " +
          'java.lang.IllegalStateException: Attempting to launch an unregistered ActivityResultLauncher',
      ),
    );

    await expect(pickImageFromGallery()).resolves.toMatchObject({ status: 'error', needsRestart: true });
  });

  describe('when an earlier answer never came', () => {
    const picked = { canceled: false, assets: [{ uri: 'file://b.jpg', width: 1, height: 1 }] };

    beforeEach(() => jest.useFakeTimers());
    afterEach(async () => {
      // A launch that is answered leaves nothing behind for the next test.
      launch.mockReset().mockResolvedValue(picked);
      await pickImageFromGallery();
      jest.useRealTimers();
    });

    it('opens the picker although the library calls the first launch after it cancelled', async () => {
      launch
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValueOnce({ canceled: true, assets: null })
        .mockResolvedValueOnce(picked);
      void pickImageFromGallery();
      jest.setSystemTime(Date.now() + 5000);

      await expect(pickImageFromGallery()).resolves.toMatchObject({ status: 'picked' });
      expect(launch).toHaveBeenCalledTimes(3);
    });

    it('gives both taps of a double tap the photo of the one picker', async () => {
      let answer: (value: typeof picked) => void = () => {};
      launch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const first = pickImageFromGallery();
      jest.setSystemTime(Date.now() + 300);
      const second = pickImageFromGallery();
      answer(picked);

      await expect(first).resolves.toMatchObject({ status: 'picked' });
      await expect(second).resolves.toMatchObject({ status: 'picked' });
      expect(launch).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['answered', () => launch.mockResolvedValueOnce(picked)],
      ['failed', () => launch.mockRejectedValueOnce(new Error('boom'))],
    ])('does not open the picker again after a cancel when the one before %s', async (_what, before) => {
      before();
      await pickImageFromGallery();
      jest.setSystemTime(Date.now() + 5000);
      launch.mockResolvedValueOnce({ canceled: true, assets: null });

      await expect(pickImageFromGallery()).resolves.toEqual({ status: 'cancelled' });
      expect(launch).toHaveBeenCalledTimes(2);
    });
  });
});
