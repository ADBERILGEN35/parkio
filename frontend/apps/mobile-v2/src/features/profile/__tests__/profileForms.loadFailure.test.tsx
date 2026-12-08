import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { ToastProvider } from '@/providers/ToastProvider';
import { gatewayErrorBody, installFakeGateway, type GatewayReply } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileEditScreen from '../../../../app/(main)/profile/edit';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

const forms: [string, ComponentType, string, string, unknown, string][] = [
  [
    'vehicle',
    VehicleScreen,
    'GET /users/me/vehicle',
    'Araç bilginiz yüklenemedi.',
    { vehicleType: 'SEDAN', plate: '35TST123' },
    '35TST123',
  ],
  [
    'account',
    ProfileEditScreen,
    'GET /users/me',
    'Hesap bilgileriniz yüklenemedi.',
    { displayName: 'Deniz', phoneNumber: '+905550000000', city: 'İzmir' },
    '+905550000000',
  ],
];

/** Save sends every field, so saving a form that never loaded erased the stored values. */
describe.each(forms)('%s form', (_name, Screen, route, loadError, stored, storedText) => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  function renderForm(reply: () => GatewayReply | Promise<GatewayReply>) {
    uninstall = installFakeGateway({ [route]: reply }).uninstall;
    renderWithProviders(
      <ToastProvider>
        <Screen />
      </ToastProvider>,
    );
  }

  it('offers no Save while the stored values load', async () => {
    let answer: (reply: GatewayReply) => void = () => undefined;
    renderForm(() => new Promise<GatewayReply>((resolve) => (answer = resolve)));
    expect(screen.queryByText('Kaydet')).toBeNull();

    await waitFor(() => {
      answer({ status: 200, data: stored });
      expect(screen.getByDisplayValue(storedText)).toBeTruthy();
    });
    expect(screen.getByText('Kaydet')).toBeTruthy();
  });

  it('offers a retry instead of an empty form when they cannot be loaded', async () => {
    let reply: GatewayReply = { status: 403, data: gatewayErrorBody('FORBIDDEN') };
    renderForm(() => reply);

    expect(await screen.findByText(loadError)).toBeTruthy();
    expect(screen.queryByText('Kaydet')).toBeNull();

    reply = { status: 200, data: stored };
    fireEvent.press(screen.getByText('Tekrar dene'));
    expect(await screen.findByDisplayValue(storedText)).toBeTruthy();
    expect(screen.getByText('Kaydet')).toBeTruthy();
  });
});
