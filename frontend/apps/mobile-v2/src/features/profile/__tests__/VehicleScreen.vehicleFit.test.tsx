import { AccessibilityInfo, Platform } from 'react-native';
import { fireEvent, screen } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

const MATCH_HINT_TR = 'Küçük araç, park yeri paylaşırken “Hatchback” olarak geçer.';
const TRUCK_NOTE_TR = 'Kamyonete yalnızca “Tüm araçlar” olarak işaretlenen park yerleri uyar.';

/**
 * #811: the profile's vehicle types and the share form's sizes are two lists. The chips keep their
 * short names (one line), a hint names the one that differs, and a truck driver is told, also
 * through the screen reader, that only spots marked "Tüm araçlar" fit.
 */
describe('profile vehicle: matching names and the truck note (#811)', () => {
  let uninstall: () => void = () => undefined;

  afterEach(() => {
    uninstall();
    jest.restoreAllMocks();
    // React Native's jest setup already mocks announceForAccessibility, so restoring keeps its calls.
    jest.clearAllMocks();
  });

  function renderVehicle(vehicleType: string | null) {
    uninstall = installFakeGateway({
      'GET /users/me/vehicle': () => ({ status: 200, data: { vehicleType, plate: null } }),
    }).uninstall;
    return renderWithProviders(
      <ToastProvider>
        <VehicleScreen />
      </ToastProvider>,
    );
  }

  it('keeps the chip short and names the share form size in a hint', async () => {
    renderVehicle('SEDAN');

    expect(await screen.findByRole('button', { name: 'Küçük araç' })).toBeTruthy();
    expect(screen.getByText(MATCH_HINT_TR)).toBeTruthy();
    expect(screen.queryByText(TRUCK_NOTE_TR)).toBeNull();
  });

  async function chooseTruck() {
    renderVehicle('SEDAN');
    // The saved vehicle hydrates the screen first; a press before that would be overwritten.
    await screen.findByRole('button', { name: 'Sedan', selected: true });
    expect(screen.queryByText(TRUCK_NOTE_TR)).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Kamyonet' }));
    return screen.getByText(TRUCK_NOTE_TR);
  }

  it('tells a truck driver which spots fit once the truck is chosen, and announces it on iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');

    const note = await chooseTruck();

    expect(note.props.accessibilityLiveRegion).toBe('polite');
    expect(announce).toHaveBeenCalledWith(TRUCK_NOTE_TR);
  });

  it('leaves the announcement to the live region on Android, so the note is read once', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');

    const note = await chooseTruck();

    expect(note.props.accessibilityLiveRegion).toBe('polite');
    expect(announce).not.toHaveBeenCalled();
  });

  it('shows the note for a saved truck, and keeps the English copy in step', async () => {
    renderVehicle('TRUCK');

    expect(await screen.findByText(TRUCK_NOTE_TR)).toBeTruthy();
    expect(en['profile.vehicle.SMALL_CAR']).toBe('Small car');
    expect(en['profile.vehicle.matchHint']).toBe(
      'When you share a spot, a small car is listed as “Hatchback”.',
    );
    expect(en['profile.vehicle.truckNote']).toBe('Only spots marked “All vehicles” fit a truck.');
  });
});
