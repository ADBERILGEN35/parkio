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
});
