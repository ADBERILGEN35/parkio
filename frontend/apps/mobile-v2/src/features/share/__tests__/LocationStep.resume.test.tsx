import { act, screen } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { AppState, type AppStateStatus } from 'react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

const mockPermission = { current: { granted: false, canAskAgain: false, status: 'denied' } };

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(async () => mockPermission.current),
  requestForegroundPermissionsAsync: jest.fn(async () => mockPermission.current),
  getCurrentPositionAsync: jest.fn(async () => ({
    coords: { latitude: 38.4192, longitude: 27.1287, accuracy: 8 },
    timestamp: Date.now(),
  })),
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/map/hooks', () => ({
  ...jest.requireActual('@/features/map/hooks'),
  usePlaceSearch: () => ({ data: undefined, isFetching: false }),
}));

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

describe('LocationStep and a permission granted in Settings', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
    mockPermission.current = { granted: false, canAskAgain: false, status: 'denied' };
  });

  it('places the pin when the app comes back with the permission granted', async () => {
    const listeners: ((state: AppStateStatus) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    try {
      renderWithProviders(<LocationStep />);
      await flush();
      expect(screen.getByText(tr['map.permission.openSettings'])).toBeOnTheScreen();

      mockPermission.current = { granted: true, canAskAgain: true, status: 'granted' };
      await act(async () => listeners.forEach((listener) => listener('active')));
      await flush();

      expect(screen.queryByText(tr['map.permission.openSettings'])).toBeNull();
      expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.4192, longitude: 27.1287 });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('LocationStep asking for the location', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
    jest.mocked(Location.requestForegroundPermissionsAsync).mockClear();
    jest
      .spyOn(AppState, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('asks once: a denial does not bring the dialog back', async () => {
    mockPermission.current = { granted: false, canAskAgain: true, status: 'undetermined' };
    // The user answers the system dialog a moment later, with "Don't allow".
    jest.mocked(Location.requestForegroundPermissionsAsync).mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ granted: false, canAskAgain: true, status: 'denied' } as never), 20),
        ),
    );
    renderWithProviders(<LocationStep />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    // The system may still ask once more, so the button offers the dialog, by name.
    expect(screen.getByText(tr['share.location.askPermission'])).toBeOnTheScreen();
  });
});
