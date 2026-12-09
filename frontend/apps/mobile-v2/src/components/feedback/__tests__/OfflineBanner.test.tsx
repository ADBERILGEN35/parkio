import { AccessibilityInfo } from 'react-native';
import { act } from '@testing-library/react-native';
import NetInfo from '@react-native-community/netinfo';
import { renderWithProviders } from '@/test/renderWithProviders';
import { OFFLINE_ANNOUNCE_DELAY_MS, ONLINE_RESET_DELAY_MS, OfflineBanner } from '../OfflineBanner';

type Listener = (state: { isConnected: boolean }) => void;

/** Going offline is said once per offline period, not on every flap of the network. */
describe('offline announcement', () => {
  let listener: Listener = () => undefined;

  beforeEach(() => {
    jest.useFakeTimers();
    (NetInfo.addEventListener as jest.Mock).mockImplementation((next: Listener) => {
      listener = next;
      return jest.fn();
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function network(isConnected: boolean, thenWaitMs: number) {
    act(() => listener({ isConnected }));
    act(() => jest.advanceTimersByTime(thenWaitMs));
  }

  it('says it once while the network flaps, and again after a real reconnection', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    renderWithProviders(<OfflineBanner />);

    network(false, 500);
    expect(announce).not.toHaveBeenCalled();
    network(false, OFFLINE_ANNOUNCE_DELAY_MS);
    expect(announce).toHaveBeenCalledTimes(1);

    network(true, 1_000);
    network(false, OFFLINE_ANNOUNCE_DELAY_MS * 2);
    expect(announce).toHaveBeenCalledTimes(1);

    network(true, ONLINE_RESET_DELAY_MS);
    network(false, OFFLINE_ANNOUNCE_DELAY_MS);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenLastCalledWith('Bağlantı yok');
  });
});
