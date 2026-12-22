import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { en, tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileEditScreen from '../../../../app/(main)/profile/edit';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

const NAME_ERROR = 'Görünen ad: bu değeri kontrol edin.';

/**
 * C22 (profile edit): a name the form sends follows user-service's rule, the shared
 * `isValidDisplayName`: a control character anywhere is refused before anything is sent, never
 * trimmed away. The stored name passes as it is, even one saved before the rule, and is sent only when
 * it changed.
 */
describe('display name (C22)', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  function renderAccount(displayName: string) {
    let stored = { displayName, phoneNumber: null, city: 'İzmir' };
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: stored }),
      'PATCH /users/me': (request) => {
        stored = { ...stored, ...(request.body as object) };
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

  it.each([
    ['a tab inside it', 'Deniz\tKaya'],
    ['a newline at its end', 'Deniz Kaya\n'],
  ])('refuses a changed name with %s before sending it, with the field message', async (_case, typed) => {
    const gateway = renderAccount('Deniz');

    fireEvent.changeText(await screen.findByDisplayValue('Deniz'), typed);
    fireEvent.press(screen.getByText('Kaydet'));

    expect(await screen.findByText(NAME_ERROR)).toBeTruthy();
    await act(async () => undefined);
    expect(patches(gateway)).toHaveLength(0);

    fireEvent.changeText(screen.getByDisplayValue(typed), 'Deniz Kaya');
    expect(screen.queryByText(NAME_ERROR)).toBeNull();
    fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(patches(gateway)[0]?.body).toEqual({ displayName: 'Deniz Kaya' }));
  });

  // user-service keeps the no-break spaces that JavaScript's trim() removes.
  it.each([
    ['a letter between no-break spaces', '\u00a0A\u00a0'],
    ['two no-break spaces', '\u00a0\u00a0'],
  ])('saves a changed name the server accepts: %s', async (_case, typed) => {
    const gateway = renderAccount('Deniz');

    fireEvent.changeText(await screen.findByDisplayValue('Deniz'), typed);
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(patches(gateway)[0]?.body).toEqual({ displayName: typed }));
  });

  it.each([
    ['empty', ''],
    ['one character', 'D'],
    ['only spaces the server strips', '\u3000  '],
  ])('does not send a changed name that is too short for the server: %s', async (_case, typed) => {
    const gateway = renderAccount('Deniz');

    fireEvent.changeText(await screen.findByDisplayValue('Deniz'), typed);
    fireEvent.press(screen.getByText('Kaydet'));
    await act(async () => undefined);

    expect(patches(gateway)).toHaveLength(0);
  });

  it.each([
    ['too short for the rule today', 'D'],
    ['with a control character', 'Deniz\u0007'],
    ['made only of no-break spaces', '\u00a0\u00a0'],
    ['made only of ideographic spaces', '\u3000\u3000'],
  ])('sends a city change without an unchanged stored name %s', async (_case, legacyName) => {
    const gateway = renderAccount(legacyName);

    fireEvent.changeText(await screen.findByDisplayValue('İzmir'), 'Ankara');
    fireEvent.press(screen.getByText('Kaydet'));

    await waitFor(() => expect(patches(gateway)).toHaveLength(1));
    expect(patches(gateway)[0]?.body).toEqual({ city: 'Ankara' });
    expect(screen.queryByText(NAME_ERROR)).toBeNull();
  });

  it('words the message like the web, with the field label, in both languages', () => {
    const label = { label: tr['profile.account.displayName'] };
    expect(tr['common.error.fieldInvalid'].replace('{label}', label.label)).toBe(NAME_ERROR);
    expect(en['common.error.fieldInvalid'].replace('{label}', en['profile.account.displayName'])).toBe(
      'Display name: check this value.',
    );
  });
});
