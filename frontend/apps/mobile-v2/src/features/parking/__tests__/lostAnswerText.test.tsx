import { fireEvent, screen } from '@testing-library/react-native';
import { NetworkError } from '@parkio/api-client';
import type { LocationState } from '@/features/map/hooks';
import { en, tr } from '@/i18n/translations';
import { parkingApi } from '@/services/api';
import { writeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ActiveParkingSessionBanner } from '../ActiveParkingSessionBanner';
import { ParkHereStartControl } from '../ParkHereStartControl';

jest.mock('@/services/api', () => ({
  parkingApi: {
    getActiveParkingSession: jest.fn(),
    getParkingSessionLifecycleConfig: jest.fn(async () => ({ confirmAfterMs: 86_400_000 })),
    startParkingSession: jest.fn(),
    completeParkingSession: jest.fn(),
    cancelParkingSession: jest.fn(),
  },
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('../acquireParkingPosition', () => ({
  acquireParkingPosition: jest.fn(async () => ({ ok: true, latitude: 38.4237, longitude: 27.1428 })),
}));

const location = {
  status: 'granted',
  canAskAgain: true,
  getCanAskAgain: () => true,
} as unknown as LocationState;

const parked = () => {
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  return {
    id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
    status: 'ACTIVE',
    parkingSource: 'MANUAL',
    startedAt: at,
    endedAt: null,
    latitude: 38.4237,
    longitude: 27.1428,
    estimatedFee: null,
    lastConfirmedAt: at,
    completionType: null,
  };
};

const LANGUAGES = [
  ['tr', tr, 'Yanıt alamadık. Tekrar deneyin, iki kez işlenmez.'],
  ['en', en, 'We got no answer. Try again, it is not done twice.'],
] as const;

describe.each(LANGUAGES)('the sentence after a lost answer (%s)', (locale, words, sentence) => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await writeJson('locale', locale);
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@example.test', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  const press = async (name: string) =>
    fireEvent.press(await screen.findByRole('button', { name }));

  // What counts stands at its end, and two lines cut that off on a narrow phone.
  async function expectWholeSentence() {
    expect((await screen.findByText(sentence)).props.numberOfLines).toBeUndefined();
  }

  it('can be read to its end when a parking was started', async () => {
    (parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(null);
    (parkingApi.startParkingSession as jest.Mock).mockRejectedValue(new NetworkError());
    renderWithProviders(<ParkHereStartControl location={location} />);
    await press(words['parkingSession.start.cta']);
    await expectWholeSentence();
  });

  it.each(['complete', 'cancel'] as const)('can be read to its end when a parking was ended (%s)', async (way) => {
    (parkingApi.getActiveParkingSession as jest.Mock).mockResolvedValue(parked());
    (parkingApi[`${way}ParkingSession`] as jest.Mock).mockRejectedValue(new NetworkError());
    renderWithProviders(<ActiveParkingSessionBanner />);
    await press(words[`parkingSession.${way}.cta`]);
    await press(words[`parkingSession.${way}.confirmCta`]);
    await expectWholeSentence();
  });
});
