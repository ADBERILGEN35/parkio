import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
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

/** A cached value filled the form once; the refetch's newer value was ignored and Save sent the old one. */
describe('stored values changed elsewhere', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  it('shows the refetched account values and saves only the field the user changed', async () => {
    let stored = { displayName: 'Deniz', phoneNumber: '+905550000000', city: 'İzmir' };
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: stored }),
      'PATCH /users/me': (request) => ({ status: 200, data: { ...stored, ...(request.body as object) } }),
    });
    uninstall = gateway.uninstall;
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <ProfileEditScreen />
      </ToastProvider>,
    );
    expect(await screen.findByDisplayValue('İzmir')).toBeTruthy();

    stored = { ...stored, city: 'Ankara' };
    await queryClient.invalidateQueries();
    expect(await screen.findByDisplayValue('Ankara', { normalizer: (value) => value })).toBeTruthy();

    fireEvent.changeText(screen.getByDisplayValue('Deniz'), 'Deniz K');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(gateway.seen.some((r) => r.call === 'PATCH /users/me')).toBe(true));
    expect(gateway.seen.find((r) => r.call === 'PATCH /users/me')?.body).toEqual({ displayName: 'Deniz K' });
  });

  it('saves nothing when the user changed nothing, even after typing and reverting', async () => {
    let stored = { displayName: 'Deniz', phoneNumber: '+905550000000', city: 'İzmir' };
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: stored }),
      'PATCH /users/me': (request) => ({ status: 200, data: { ...stored, ...(request.body as object) } }),
    });
    uninstall = gateway.uninstall;
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <ProfileEditScreen />
      </ToastProvider>,
    );
    fireEvent.changeText(await screen.findByDisplayValue('Deniz'), 'Deniz K');
    fireEvent.changeText(screen.getByDisplayValue('Deniz K'), 'Deniz');

    stored = { ...stored, displayName: 'Derya' };
    await queryClient.invalidateQueries();
    expect(await screen.findByDisplayValue('Derya')).toBeTruthy();

    fireEvent.press(screen.getByText('Kaydet'));
    await act(async () => undefined);
    expect(gateway.seen.some((r) => r.call === 'PATCH /users/me')).toBe(false);
  });

  it('keeps what the user typed while a save was in flight', async () => {
    const stored = { displayName: 'Deniz', phoneNumber: '+905550000000', city: 'İzmir' };
    let answer: (reply: GatewayReply) => void = () => undefined;
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: stored }),
      'PATCH /users/me': () => new Promise<GatewayReply>((resolve) => (answer = resolve)),
    });
    uninstall = gateway.uninstall;
    renderWithProviders(
      <ToastProvider>
        <ProfileEditScreen />
      </ToastProvider>,
    );
    fireEvent.changeText(await screen.findByDisplayValue('Deniz'), 'Deniz K');
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(gateway.seen.some((r) => r.call === 'PATCH /users/me')).toBe(true));

    fireEvent.changeText(screen.getByDisplayValue('İzmir'), 'Bursa');
    await act(async () => answer({ status: 200, data: { ...stored, displayName: 'Deniz K' } }));

    expect(await screen.findByDisplayValue('Bursa')).toBeTruthy();
    expect(screen.getByDisplayValue('Deniz K')).toBeTruthy();
  });

  it('sends the newer stored type when the user changed only the plate', async () => {
    let stored = { vehicleType: 'SEDAN', plate: '35TST123' };
    const gateway = installFakeGateway({
      'GET /users/me/vehicle': () => ({ status: 200, data: stored }),
      'PUT /users/me/vehicle': (request) => ({ status: 200, data: request.body }),
    });
    uninstall = gateway.uninstall;
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <VehicleScreen />
      </ToastProvider>,
    );
    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), '35TST999');

    stored = { vehicleType: 'SUV', plate: '35TST123' };
    await queryClient.invalidateQueries();
    // The untouched type follows the newer stored one; the changed plate stays.
    expect(await screen.findByRole('button', { name: 'SUV', selected: true })).toBeTruthy();
    expect(screen.getByDisplayValue('35TST999')).toBeTruthy();

    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() =>
      expect(gateway.seen.find((r) => r.call === 'PUT /users/me/vehicle')?.body).toEqual({
        vehicleType: 'SUV',
        plate: '35TST999',
      }),
    );
  });

  it('treats a saved lower-case plate as stored, so a later plate from elsewhere is not overwritten', async () => {
    let stored = { vehicleType: 'SEDAN', plate: '35TST123' };
    const gateway = installFakeGateway({
      'GET /users/me/vehicle': () => ({ status: 200, data: stored }),
      'PUT /users/me/vehicle': (request) => {
        const body = request.body as { vehicleType: string; plate: string | null };
        stored = { vehicleType: body.vehicleType, plate: (body.plate ?? '').trim().toUpperCase() };
        return { status: 200, data: stored };
      },
    });
    uninstall = gateway.uninstall;
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <VehicleScreen />
      </ToastProvider>,
    );
    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), '35abc123');
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(gateway.seen.filter((r) => r.call === 'PUT /users/me/vehicle')).toHaveLength(1));
    // The field shows the plate as stored.
    expect(await screen.findByDisplayValue('35ABC123')).toBeTruthy();

    stored = { vehicleType: 'SEDAN', plate: '06XYZ789' };
    await queryClient.invalidateQueries();
    expect(await screen.findByDisplayValue('06XYZ789')).toBeTruthy();

    fireEvent.press(screen.getByRole('button', { name: 'SUV' }));
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() =>
      expect(gateway.seen.filter((r) => r.call === 'PUT /users/me/vehicle')[1]?.body).toEqual({
        vehicleType: 'SUV',
        plate: '06XYZ789',
      }),
    );
  });

  it('treats a saved city with a trailing space as stored, so a later city from elsewhere is shown', async () => {
    let stored = { displayName: 'Deniz', phoneNumber: '+905550000000', city: 'İzmir' };
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: stored }),
      'PATCH /users/me': (request) => {
        const body = request.body as Record<string, string>;
        stored = { ...stored, ...Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v.trim()])) };
        return { status: 200, data: stored };
      },
    });
    uninstall = gateway.uninstall;
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <ProfileEditScreen />
      </ToastProvider>,
    );
    fireEvent.changeText(await screen.findByDisplayValue('İzmir'), 'Ankara ');
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(gateway.seen.filter((r) => r.call === 'PATCH /users/me')).toHaveLength(1));
    // The field shows the city as stored, without the trailing space.
    expect(await screen.findByDisplayValue('Ankara', { normalizer: (value) => value })).toBeTruthy();

    stored = { ...stored, city: 'Bursa' };
    await queryClient.invalidateQueries();
    expect(await screen.findByDisplayValue('Bursa')).toBeTruthy();

    fireEvent.changeText(screen.getByDisplayValue('Deniz'), 'Deniz K');
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() =>
      expect(gateway.seen.filter((r) => r.call === 'PATCH /users/me')[1]?.body).toEqual({ displayName: 'Deniz K' }),
    );
  });

  it('shows the refetched vehicle while the user has changed nothing', async () => {
    let stored = { vehicleType: 'SEDAN', plate: '35TST123' };
    const gateway = installFakeGateway({
      'GET /users/me/vehicle': () => ({ status: 200, data: stored }),
      'PUT /users/me/vehicle': (request) => ({ status: 200, data: request.body }),
    });
    uninstall = gateway.uninstall;
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <VehicleScreen />
      </ToastProvider>,
    );
    expect(await screen.findByDisplayValue('35TST123')).toBeTruthy();

    stored = { vehicleType: 'SUV', plate: '06TST456' };
    await queryClient.invalidateQueries();
    expect(await screen.findByDisplayValue('06TST456')).toBeTruthy();
  });
});
