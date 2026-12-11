import { waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { configureForegroundHandling } from '../pushNotifications';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockSetNotificationChannelAsync = jest.fn();
const mockStoredFiles = new Map<string, unknown>();

jest.mock('expo-notifications', () => ({
  // The values of expo-notifications 56.
  AndroidImportance: { LOW: 4, DEFAULT: 5 },
  setNotificationHandler: () => undefined,
  setNotificationChannelAsync: (...args: unknown[]) => mockSetNotificationChannelAsync(...args),
}));
jest.mock('@/services/api', () => ({ notificationsApi: {} }));
jest.mock('@/services/jsonStore', () => ({
  readJson: async (key: string) => mockStoredFiles.get(key) ?? null,
  writeJson: async () => undefined,
  removeJson: async () => undefined,
}));

const LOW = 4;
const DEFAULT = 5;

async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
  }
}

/**
 * D-P23, C29: a push that asks for no action now never rings. The server sends it on the Android
 * channel `quiet`, which the app creates at importance LOW (no sound, no pop-up, still listed);
 * urgent pushes stay on `default`, which stays as it was.
 */
describe('Android notification channels', () => {
  beforeEach(() => {
    mockSetNotificationChannelAsync.mockReset();
    mockSetNotificationChannelAsync.mockResolvedValue(null);
    mockStoredFiles.clear();
  });

  it('creates the quiet channel at importance LOW next to the unchanged default channel', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');

    configureForegroundHandling();

    await waitFor(() => expect(mockSetNotificationChannelAsync).toHaveBeenCalledTimes(2));
    expect(mockSetNotificationChannelAsync).toHaveBeenCalledWith('default', { name: 'Parkio', importance: DEFAULT });
    expect(mockSetNotificationChannelAsync).toHaveBeenCalledWith('quiet', {
      name: 'Parkio (sessiz)',
      importance: LOW,
    });
  });

  it('names the quiet channel in English when the app is set to English', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockStoredFiles.set('locale', 'en');

    configureForegroundHandling();

    await waitFor(() =>
      expect(mockSetNotificationChannelAsync).toHaveBeenCalledWith('quiet', {
        name: 'Parkio (silent)',
        importance: LOW,
      }),
    );
  });

  it('says so, and rejects nothing, when the quiet channel cannot be created', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockSetNotificationChannelAsync.mockImplementation(async (id: string) => {
      if (id === 'quiet') throw new Error('channel not created');
      return null;
    });

    configureForegroundHandling();

    await waitFor(() => expect(warn).toHaveBeenCalledWith('[push] quiet channel setup failed', 'channel not created'));
    warn.mockRestore();
  });

  it('creates no channel on iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');

    configureForegroundHandling();
    await settle();

    expect(mockSetNotificationChannelAsync).not.toHaveBeenCalled();
  });
});
