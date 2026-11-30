import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { useLocation } from '../hooks';

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));

const mocked = Location as jest.Mocked<typeof Location>;

/** #683 (MAP-05): a denied permission or a missing fix used to fail silently. */
describe('useLocation reports why there is no position', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.getForegroundPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: true,
    } as never);
  });

  it('reports a denied permission', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: false,
    } as never);
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    let position: unknown = 'unset';
    await act(async () => {
      position = await result.current.request();
    });

    expect(position).toBeNull();
    expect(result.current.status).toBe('denied');
    expect(result.current.error).toBe('denied');
  });

  it('reports a missing fix when permission is granted but no position comes', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
    } as never);
    mocked.getCurrentPositionAsync.mockRejectedValue(new Error('Location unavailable'));
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    await act(async () => {
      await result.current.request();
    });

    expect(result.current.status).toBe('granted');
    expect(result.current.error).toBe('unavailable');
  });

  it('clears the error once a position arrives', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
    } as never);
    mocked.getCurrentPositionAsync
      .mockRejectedValueOnce(new Error('Location unavailable'))
      .mockResolvedValueOnce({ coords: { latitude: 38.42, longitude: 27.14, accuracy: 10 } } as never);
    const { result } = renderHook(() => useLocation());
    await waitFor(() => expect(mocked.getForegroundPermissionsAsync).toHaveBeenCalled());

    await act(async () => {
      await result.current.request();
    });
    expect(result.current.error).toBe('unavailable');

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.position).toEqual({ lat: 38.42, lng: 27.14 });
  });
});
