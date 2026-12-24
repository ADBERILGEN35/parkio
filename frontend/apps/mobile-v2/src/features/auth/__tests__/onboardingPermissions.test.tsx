import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { ScrollView } from 'react-native';
import * as Location from 'expo-location';
import { tr } from '@/i18n/translations';
import { requestPushPermissions } from '@/services/pushNotifications';
import { renderWithProviders } from '@/test/renderWithProviders';
import PermissionsScreen from '../../../../app/(onboarding)/permissions';

const mockReplace = jest.fn();
const mockRequestCamera = jest.fn(async () => ({}));

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => useEffect(effect, [effect]),
    useRouter: () => ({ replace: mockReplace, dismissAll: jest.fn(), canDismiss: () => true }),
  };
});
jest.mock('expo-location', () => ({ requestForegroundPermissionsAsync: jest.fn(async () => ({})) }));
jest.mock('expo-camera', () => ({ useCameraPermissions: () => [null, mockRequestCamera] }));
jest.mock('@/services/pushNotifications', () => ({ requestPushPermissions: jest.fn(async () => undefined) }));

/** The cards in their order, with the request that puts each one's question to the system. */
const CARDS = [
  { kind: 'location', request: () => jest.mocked(Location.requestForegroundPermissionsAsync) },
  { kind: 'notifications', request: () => jest.mocked(requestPushPermissions) },
  { kind: 'camera', request: () => mockRequestCamera },
] as const;

/**
 * App Store: a page shown before the system's question has one button, which leads to that
 * question, and no word that answers it ("Allow") or way around it ("Not now").
 */
describe('permission cards before the system question', () => {
  beforeEach(() => jest.clearAllMocks());

  it('has one button on each card, and pressing it asks the system', async () => {
    renderWithProviders(<PermissionsScreen />);

    for (const { kind, request } of CARDS) {
      expect(screen.getByText(tr[`onboarding.permission.${kind}.title`])).toBeOnTheScreen();
      const buttons = screen.getAllByRole('button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveAccessibleName(tr['common.next']);
      expect(request()).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.press(buttons[0]);
      });
      expect(request()).toHaveBeenCalledTimes(1);
    }

    expect(mockReplace).toHaveBeenCalledWith('/(onboarding)/welcome');
  });

  it('goes on after a refusal: the question is asked once, not until it is granted', async () => {
    jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValueOnce({
      granted: false,
      canAskAgain: true,
      status: 'denied',
    } as never);
    renderWithProviders(<PermissionsScreen />);
    await act(async () => {
      fireEvent.press(screen.getByRole('button'));
    });

    expect(screen.getByText(tr['onboarding.permission.notifications.title'])).toBeOnTheScreen();
  });

  it('keeps the button within reach at a large text size: the card scrolls', () => {
    renderWithProviders(<PermissionsScreen />);
    const page = within(screen.UNSAFE_getByType(ScrollView));

    expect(page.getByText(tr['onboarding.permission.location.title'])).toBeOnTheScreen();
    expect(page.getByRole('button')).toBeOnTheScreen();
  });
});
