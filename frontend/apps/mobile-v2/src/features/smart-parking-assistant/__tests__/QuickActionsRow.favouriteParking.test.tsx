import { act, fireEvent, screen } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { NotFoundError, ServerError } from '@parkio/api-client';
import type { MunicipalFacility } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockId = '70db58f2-4cca-4010-9315-fa46b30fba1e';
const mockRecord = jest.fn();

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: true },
  },
}));
jest.mock('@/services/api', () => ({
  placesApi: {},
  parkingApi: { getMunicipalFacility: () => mockRecord() },
}));
jest.mock('@/features/smart-parking-assistant/useQuickActionSources', () => ({
  useQuickActionSources: () => ({
    snapshot: { savedPlaces: [] },
    descriptors: [{ kind: 'FAVOURITE_PARKING', availability: 'AVAILABLE' }],
    favouriteDestinations: { data: [] },
    favouriteParking: { data: [{ id: 'favourite-1', targetId: mockId }] },
    recentDestinations: { data: [] },
  }),
}));
jest.mock('@/features/smart-parking-assistant/DestinationSearchSheet', () => ({
  DestinationSearchSheet: () => null,
}));

import { QuickActionsRow } from '../QuickActionsRow';

const record = { id: mockId, displayName: 'Örnek Otopark', addressText: 'Örnek adres' } as MunicipalFacility;
const refused = (code: string) => ({ code, message: 'x', traceId: 't', timestamp: '2026-12-24T09:00:00Z' });
const onSelect = jest.fn();

const answered = () =>
  act(async () => {
    for (let timer = 0; timer < 2; timer += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function openPicker() {
  const view = renderWithProviders(
    <QuickActionsRow
      enabled
      onSelectDestination={jest.fn()}
      onParkedCar={jest.fn()}
      onSelectFavouriteParking={onSelect}
    />,
  );
  fireEvent.press(screen.getByRole('button', { name: tr['assistant.quickActions.favouriteParking'] }));
  await answered();
  return view;
}

const row = (name: string) => screen.getByRole('button', { name });
const FALLBACK = tr['assistant.quickActions.parkingFallback'];

describe('the saved car parks in the quick actions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRecord.mockReset().mockResolvedValue(record);
  });
  afterEach(() => act(() => onlineManager.setOnline(true)));

  it('reads a row with its second line, and opens it', async () => {
    await openPicker();
    fireEvent.press(row('Örnek Otopark, Örnek adres'));
    expect(onSelect).toHaveBeenCalledWith(mockId);
  });

  it('keeps a row open to a press when only its refresh fails', async () => {
    const { queryClient } = await openPicker();
    mockRecord.mockRejectedValue(new ServerError(503, refused('SERVICE_UNAVAILABLE')));
    await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.municipalFacility(mockId) }));
    await answered();
    expect(mockRecord).toHaveBeenCalledTimes(2);
    fireEvent.press(screen.getByText('Örnek Otopark'));
    expect(onSelect).toHaveBeenCalledWith(mockId);
  });

  it.each([
    ['has never loaded', new ServerError(503, refused('SERVICE_UNAVAILABLE')), false, FALLBACK],
    ['is gone since', new NotFoundError(refused('RESOURCE_NOT_FOUND')), true, 'Örnek Otopark'],
  ])('says that one cannot be used when it %s', async (_why, error, knownBefore, name) => {
    if (!knownBefore) mockRecord.mockRejectedValue(error);
    const { queryClient } = await openPicker();
    if (knownBefore) {
      mockRecord.mockRejectedValue(error);
      await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.municipalFacility(mockId) }));
      await answered();
    }
    const unavailable = row(`${name}, ${tr['assistant.quickActions.unavailable']}`);
    expect(unavailable).toBeDisabled();
    fireEvent.press(unavailable);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('says that there is no connection, not that it loads', async () => {
    act(() => onlineManager.setOnline(false));
    await openPicker();
    expect(row(`${FALLBACK}, ${tr['common.offline']}`)).toBeDisabled();

    await act(async () => onlineManager.setOnline(true));
    await answered();
    expect(row('Örnek Otopark, Örnek adres')).toBeEnabled();
  });
});
