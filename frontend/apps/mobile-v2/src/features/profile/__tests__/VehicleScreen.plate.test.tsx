import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

/** user-service checks a plate after upper-casing it (C15: 2 to 10 letters or digits), so the form checks the same form. */
describe('profile vehicle plate', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  function renderVehicle() {
    const gateway = installFakeGateway({
      'GET /users/me/vehicle': () => ({ status: 200, data: { vehicleType: 'SEDAN', plate: '35TST123' } }),
      'PUT /users/me/vehicle': (request) => ({ status: 200, data: request.body }),
    });
    uninstall = gateway.uninstall;
    renderWithProviders(
      <ToastProvider>
        <VehicleScreen />
      </ToastProvider>,
    );
    return gateway;
  }

  it('refuses a plate that grows past the rule when upper-cased, before sending it', async () => {
    const gateway = renderVehicle();
    // Nine characters typed, eighteen letters once upper-cased ("ß" becomes "SS"): more than ten.
    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), 'ß'.repeat(9));
    fireEvent.press(screen.getByText('Kaydet'));

    expect(await screen.findByText('Geçerli bir plaka girin: 2–10 harf veya rakam.')).toBeOnTheScreen();
    expect(gateway.seen.some((r) => r.call === 'PUT /users/me/vehicle')).toBe(false);

    fireEvent.changeText(screen.getByDisplayValue('ß'.repeat(9)), '35abc123');
    expect(screen.queryByText('Geçerli bir plaka girin: 2–10 harf veya rakam.')).not.toBeOnTheScreen();
  });

  it('sends the plate in its stored form and shows that form after the save', async () => {
    const gateway = renderVehicle();
    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), ' 35abc123 ');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() =>
      expect(gateway.seen.find((r) => r.call === 'PUT /users/me/vehicle')?.body).toEqual({
        vehicleType: 'SEDAN',
        plate: '35ABC123',
      }),
    );
    expect(await screen.findByDisplayValue('35ABC123')).toBeOnTheScreen();
  });
});
