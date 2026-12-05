import { fireEvent, screen } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

const TRUCK_NOTE_TR = 'Kamyonete yalnızca “Tüm araçlar” işaretli park yerleri uyar.';

/**
 * #811: the profile's vehicle types name their counterpart in the share form's list, and a
 * truck driver is told that only spots marked "Tüm araçlar" fit.
 */
describe('profile vehicle: matching names and the truck note (#811)', () => {
  let uninstall: () => void = () => undefined;

  afterEach(() => uninstall());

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

  it('names the share form size the small car matches', async () => {
    renderVehicle('SEDAN');

    expect(await screen.findByText('Küçük araç (hatchback)')).toBeTruthy();
    expect(screen.queryByText(TRUCK_NOTE_TR)).toBeNull();
  });

  it('tells a truck driver which spots fit, once the truck is chosen', async () => {
    renderVehicle('SEDAN');
    // The saved vehicle hydrates the screen first; a press before that would be overwritten.
    await screen.findByRole('button', { name: 'Sedan', selected: true });
    expect(screen.queryByText(TRUCK_NOTE_TR)).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: 'Kamyonet' }));

    expect(screen.getByText(TRUCK_NOTE_TR)).toBeTruthy();
  });

  it('shows the note for a saved truck, and keeps the English copy in step', async () => {
    renderVehicle('TRUCK');

    expect(await screen.findByText(TRUCK_NOTE_TR)).toBeTruthy();
    expect(en['profile.vehicle.SMALL_CAR']).toBe('Small car (hatchback)');
    expect(en['profile.vehicle.truckNote']).toBe('Only spots marked “All vehicles” fit a truck.');
  });
});
