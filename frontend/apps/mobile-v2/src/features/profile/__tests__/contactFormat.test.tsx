import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { en, tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileEditScreen from '../../../../app/(main)/profile/edit';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

const PHONE_RULE = 'Başta isteğe bağlı + ve 8–15 rakam. Boşluk, -, ., ( ve ) yok sayılır.';
const PHONE_ERROR = 'Geçerli bir telefon numarası girin: başta isteğe bağlı + ve 8–15 rakam.';
const PLATE_RULE = '2–10 harf veya rakam. Boşluk, - ve . yok sayılır.';
const PLATE_ERROR = 'Geçerli bir plaka girin: 2–10 harf veya rakam.';

/**
 * C15 (D-H5): one phone and plate rule for user-service, web and mobile. The forms show the rule next
 * to the field, check only a value the user changed (compared in the normalised form on both sides,
 * so a value stored before the rule never blocks a save), and send the normalised form.
 */
describe('phone number (C15)', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  function renderAccount(phoneNumber: string | null) {
    let stored = { displayName: 'Deniz', phoneNumber, city: 'İzmir' };
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: stored }),
      'PATCH /users/me': (request) => {
        const body = request.body as { phoneNumber?: string };
        const next = { ...stored, ...body };
        // The server stores the normalised phone, null when empty.
        if (body.phoneNumber !== undefined) next.phoneNumber = body.phoneNumber === '' ? null : body.phoneNumber;
        stored = next;
        return { status: 200, data: stored };
      },
    });
    uninstall = gateway.uninstall;
    renderWithProviders(
      <ToastProvider>
        <ProfileEditScreen />
      </ToastProvider>,
    );
    return gateway;
  }

  const patches = (gateway: ReturnType<typeof renderAccount>) =>
    gateway.seen.filter((request) => request.call === 'PATCH /users/me');

  it('shows the rule next to the field, in both languages', async () => {
    renderAccount('+905550000000');

    expect(await screen.findByText(PHONE_RULE)).toBeTruthy();
    expect(tr['profile.account.phoneRule']).toBe(PHONE_RULE);
    expect(en['profile.account.phoneRule']).toBe(
      'An optional + and 8 to 15 digits. Spaces, -, ., ( and ) are ignored.',
    );
  });

  it('sends a changed phone in its normalised form and shows that form after the save', async () => {
    const gateway = renderAccount('+905550000000');

    fireEvent.changeText(await screen.findByDisplayValue('+905550000000'), '0 (532) 111-22.33');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(patches(gateway)).toHaveLength(1));
    expect(patches(gateway)[0]?.body).toEqual({ phoneNumber: '05321112233' });
    expect(await screen.findByDisplayValue('05321112233')).toBeTruthy();
  });

  it('refuses a changed phone that breaks the rule before sending it, with the rule', async () => {
    const gateway = renderAccount('+905550000000');

    fireEvent.changeText(await screen.findByDisplayValue('+905550000000'), 'telefon yok');
    fireEvent.press(screen.getByText('Kaydet'));

    expect(await screen.findByText(PHONE_ERROR)).toBeTruthy();
    fireEvent.changeText(screen.getByDisplayValue('telefon yok'), '0532 111');
    fireEvent.press(screen.getByText('Kaydet'));
    expect(screen.getByText(PHONE_ERROR)).toBeTruthy();
    await act(async () => undefined);
    expect(patches(gateway)).toHaveLength(0);

    fireEvent.changeText(screen.getByDisplayValue('0532 111'), '+90 532 111 22 33');
    expect(screen.queryByText(PHONE_ERROR)).toBeNull();
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(patches(gateway)[0]?.body).toEqual({ phoneNumber: '+905321112233' }));
  });

  it('lets a phone stored before the rule stay while another field is saved', async () => {
    const gateway = renderAccount('tel 0532');

    fireEvent.changeText(await screen.findByDisplayValue('İzmir'), 'Ankara');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(patches(gateway)).toHaveLength(1));
    expect(patches(gateway)[0]?.body).toEqual({ city: 'Ankara' });
    expect(screen.queryByText(PHONE_ERROR)).toBeNull();
  });

  it('does not count a stored phone typed again in another format as a change', async () => {
    const gateway = renderAccount('0532 111 22 33');

    fireEvent.changeText(await screen.findByDisplayValue('0532 111 22 33'), '05321112233');
    fireEvent.changeText(screen.getByDisplayValue('İzmir'), 'Ankara');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(patches(gateway)).toHaveLength(1));
    expect(patches(gateway)[0]?.body).toEqual({ city: 'Ankara' });
  });

  it('removes the phone when the field is emptied', async () => {
    const gateway = renderAccount('+905550000000');

    fireEvent.changeText(await screen.findByDisplayValue('+905550000000'), '  ');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(patches(gateway)[0]?.body).toEqual({ phoneNumber: '' }));
  });
});

describe('plate (C15)', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  function renderVehicle(plate: string | null) {
    const gateway = installFakeGateway({
      'GET /users/me/vehicle': () => ({ status: 200, data: { vehicleType: 'SEDAN', plate } }),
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

  const puts = (gateway: ReturnType<typeof renderVehicle>) =>
    gateway.seen.filter((request) => request.call === 'PUT /users/me/vehicle');

  it('shows the rule next to the field, in both languages', async () => {
    renderVehicle('35TST123');

    expect(await screen.findByText(PLATE_RULE)).toBeTruthy();
    expect(en['profile.vehicle.plateRule']).toBe('2 to 10 letters or digits. Spaces, - and . are ignored.');
  });

  it('sends a changed plate upper-cased without separators, whatever the device language', async () => {
    const gateway = renderVehicle('35TST123');

    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), '34 abı-12.3');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(puts(gateway)).toHaveLength(1));
    expect(puts(gateway)[0]?.body).toEqual({ vehicleType: 'SEDAN', plate: '34ABI123' });
    expect(await screen.findByDisplayValue('34ABI123')).toBeTruthy();
  });

  it('refuses markup and a plate too long once upper-cased, before sending them', async () => {
    const gateway = renderVehicle('35TST123');

    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), '<b>35A1</b>');
    fireEvent.press(screen.getByText('Kaydet'));
    expect(await screen.findByText(PLATE_ERROR)).toBeTruthy();

    // Nine characters typed, eighteen letters once upper-cased ("ß" becomes "SS").
    fireEvent.changeText(screen.getByDisplayValue('<b>35A1</b>'), 'ß'.repeat(9));
    expect(screen.queryByText(PLATE_ERROR)).toBeNull();
    fireEvent.press(screen.getByText('Kaydet'));
    expect(await screen.findByText(PLATE_ERROR)).toBeTruthy();

    await act(async () => undefined);
    expect(puts(gateway)).toHaveLength(0);
  });

  it('keeps a plate stored before the rule as stored when only the type changes', async () => {
    const gateway = renderVehicle('35-TST-12345678');

    fireEvent.press(await screen.findByRole('button', { name: 'SUV' }));
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(puts(gateway)).toHaveLength(1));
    expect(puts(gateway)[0]?.body).toEqual({ vehicleType: 'SUV', plate: '35-TST-12345678' });
    expect(screen.queryByText(PLATE_ERROR)).toBeNull();
  });

  it('does not count a stored plate typed again in another format as a change', async () => {
    const gateway = renderVehicle('35-TST-12345678');

    fireEvent.changeText(await screen.findByDisplayValue('35-TST-12345678'), '35 tst 12345678');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(puts(gateway)).toHaveLength(1));
    expect(puts(gateway)[0]?.body).toEqual({ vehicleType: 'SEDAN', plate: '35-TST-12345678' });
    expect(screen.queryByText(PLATE_ERROR)).toBeNull();
  });

  it('removes the plate when the field is emptied', async () => {
    const gateway = renderVehicle('35TST123');

    fireEvent.changeText(await screen.findByDisplayValue('35TST123'), ' ');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(puts(gateway)[0]?.body).toEqual({ vehicleType: 'SEDAN', plate: null }));
  });
});
