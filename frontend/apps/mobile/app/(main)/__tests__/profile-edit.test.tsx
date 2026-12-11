import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, waitFor } from '@testing-library/react-native';
import type { Profile } from '@parkio/types';
import ProfileEditScreen from '../profile-edit';
import { usersApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';

jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ showSuccess: jest.fn(), showError: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  usersApi: {
    getMyProfile: jest.fn(),
    updateMyProfile: jest.fn(),
  },
}));

const mockedUsersApi = usersApi as jest.Mocked<typeof usersApi>;

function profileWith(displayName: string): Profile {
  return {
    authUserId: 'u1',
    email: 'driver@parkio.test',
    displayName,
    phoneNumber: null,
    city: null,
    status: 'ACTIVE',
    createdAt: '2026-11-01T10:00:00.000Z',
  };
}

function renderProfileEdit(displayName: string) {
  mockedUsersApi.getMyProfile.mockResolvedValue(profileWith(displayName));
  mockedUsersApi.updateMyProfile.mockImplementation(async (body) => ({
    ...profileWith(displayName),
    city: body.city ?? null,
  }));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  return renderWithProviders(
    <QueryClientProvider client={queryClient}>
      <ProfileEditScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

/** C22, profile edit: a name the form sends follows the server rule; the stored name passes as it is. */
describe('Profile edit display name rule', () => {
  it('refuses a new name with a control character and sends nothing', async () => {
    const screen = renderProfileEdit('Ada');

    fireEvent.changeText(await screen.findByLabelText('Display name'), 'Ada\tLovelace');
    fireEvent.press(screen.getByText('Save profile'));

    expect(await screen.findByText('Name must not contain control characters')).toBeTruthy();
    expect(mockedUsersApi.updateMyProfile).not.toHaveBeenCalled();
  });

  it('sends a city change while the name stored before the rule stays as it is', async () => {
    // Stored under the old length rule (Java trim keeps U+3000); stripped as a new name it is 1 character.
    const screen = renderProfileEdit('\u3000A');

    expect(await screen.findByDisplayValue('\u3000A')).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText('City'), 'Izmir');
    fireEvent.press(screen.getByText('Save profile'));

    await waitFor(() => expect(mockedUsersApi.updateMyProfile).toHaveBeenCalledTimes(1));
    expect(mockedUsersApi.updateMyProfile.mock.calls[0][0]).toEqual({ city: 'Izmir' });
  });
});
