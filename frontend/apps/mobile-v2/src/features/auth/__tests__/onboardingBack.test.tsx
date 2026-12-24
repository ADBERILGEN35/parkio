import { act, fireEvent, screen } from '@testing-library/react-native';
import { BackHandler, FlatList } from 'react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import PermissionsScreen from '../../../../app/(onboarding)/permissions';
import SlidesScreen from '../../../../app/(onboarding)/slides';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockDismissAll = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => useEffect(effect, [effect]),
    useRouter: () => ({
      push: mockPush,
      replace: mockReplace,
      dismissAll: mockDismissAll,
      canDismiss: () => true,
      back: jest.fn(),
    }),
  };
});
jest.mock('expo-location', () => ({ requestForegroundPermissionsAsync: jest.fn(async () => ({})) }));
jest.mock('expo-camera', () => ({ useCameraPermissions: () => [null, jest.fn(async () => ({}))] }));
jest.mock('@/services/pushNotifications', () => ({ requestPushPermissions: jest.fn(async () => true) }));

let hardwareBack: (() => boolean | null | undefined) | null = null;

function pressHardwareBack(): boolean {
  let handled = false;
  act(() => {
    handled = Boolean(hardwareBack?.());
  });
  return handled;
}

/** System Back inside onboarding goes one step back, like a swipe, and never repeats a step. */
describe('onboarding system back', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hardwareBack = null;
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      hardwareBack = handler;
      return { remove: jest.fn() };
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns from the second slide to the first, not to the language screen', () => {
    const said = listenOnIos();
    const scrollToIndex = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => undefined);
    renderWithProviders(<SlidesScreen />);
    // AY-16: only what changes under a reader that stays on the button.
    expect(said()).toEqual([]);
    const list = screen.UNSAFE_getByType(FlatList);
    act(() => {
      fireEvent(list, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: 750 } } });
    });
    expect(said()).toEqual([expect.stringMatching(/2.*3/)]);

    expect(pressHardwareBack()).toBe(true);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 0, animated: true });
  });

  it('leaves the first slide to the language screen', () => {
    renderWithProviders(<SlidesScreen />);
    expect(pressHardwareBack()).toBe(false);
  });

  it('returns from the second permission card to the first', async () => {
    renderWithProviders(<PermissionsScreen />);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['common.next'] }));
    });
    expect(screen.getByText(tr['onboarding.permission.notifications.title'])).toBeOnTheScreen();

    expect(pressHardwareBack()).toBe(true);
    expect(screen.getByText(tr['onboarding.permission.location.title'])).toBeOnTheScreen();
  });

  it('leaves no finished onboarding step under the welcome screen', async () => {
    renderWithProviders(<PermissionsScreen />);
    for (let card = 0; card < 3; card += 1) {
      await act(async () => {
        fireEvent.press(screen.getByRole('button', { name: tr['common.next'] }));
      });
    }

    expect(mockDismissAll).toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/(onboarding)/welcome');
    expect(mockPush).not.toHaveBeenCalledWith('/(onboarding)/welcome');
  });
});
