import { ScrollView, StyleSheet } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { NotFoundError } from '@parkio/api-client';
import type { PublicSpot } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { moderationApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';
const mockAnswer = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    const key = queryKey.join('/');
    if (key.includes('/media-access-url') || key.endsWith('/own')) return { data: undefined, refetch: jest.fn() };
    if (key.includes('my-spots')) return { data: [], refetch: jest.fn() };
    if (key.includes('sessions/active')) return { data: null, isPending: false };
    return mockAnswer();
  },
}));
jest.mock('@/services/api', () => ({
  parkingApi: {},
  moderationApi: { createReport: jest.fn(async () => ({ id: 'report-1' })) },
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => ({ ActiveParkingSessionBanner: () => null }));

const spot = (overrides: Partial<PublicSpot> = {}): PublicSpot =>
  ({
    id: mockSpotId,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    viewerOwnsSpot: false,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 40 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  }) as PublicSpot;

const loaded = (data: PublicSpot) => ({ data, isError: false, error: null, isPending: false, refetch: jest.fn() });
const gone = (data?: PublicSpot) => ({
  data,
  isError: true,
  error: new NotFoundError({ code: 'SPOT_NOT_FOUND', message: 'x', traceId: 't', timestamp: '2026-12-10T10:00:00Z' }),
  isPending: false,
  refetch: jest.fn(),
});

const page = () => (
  <ToastProvider>
    <SpotDetailScreen />
  </ToastProvider>
);

/** MM-9 (D-P6 c): a spot can be reported for 24 hours after it has ended. */
describe('reporting a spot that ends', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps the open form and its note, and sends them', async () => {
    mockAnswer.mockReturnValue(loaded(spot()));
    const view = renderWithProviders(page());
    fireEvent.press(screen.getByLabelText(tr['spot.report']));
    fireEvent.press(screen.getByText(tr['report.ABUSE_REPORT']));
    fireEvent.changeText(screen.getByLabelText(tr['spot.report.descriptionLabel']), 'Yol kapalıydı');

    mockAnswer.mockReturnValue(gone(spot()));
    view.rerender(page());
    expect(screen.getByText(tr['spot.notFound'])).toBeOnTheScreen();
    expect(screen.getByDisplayValue('Yol kapalıydı')).toBeOnTheScreen();
    await act(async () => {
      fireEvent.press(screen.getAllByText(tr['spot.report.submit']).at(-1)!);
    });
    await waitFor(() =>
      expect(moderationApi.createReport).toHaveBeenCalledWith({
        targetType: 'PARKING_SPOT',
        targetId: mockSpotId,
        reason: 'ABUSE_REPORT',
        description: 'Yol kapalıydı',
      }),
    );
  });

  it.each([
    ['left the map', () => gone(spot())],
    ['ran out of time', () => loaded(spot({ expiresAt: new Date(Date.now() - 1_000).toISOString() }))],
  ])('offers the report on a spot that %s', (_how, answer) => {
    mockAnswer.mockReturnValue(answer());
    renderWithProviders(page());
    expect(screen.getByText(tr['spot.report.ended'])).toBeOnTheScreen();
    fireEvent.press(screen.getByText(tr['spot.report']));
    expect(screen.getByText(tr['spot.report.title'])).toBeOnTheScreen();
  });

  it('leaves the end of the page free above the bar of an ended spot, as above the actions', () => {
    const room = (data: PublicSpot) => {
      mockAnswer.mockReturnValue(loaded(data));
      const view = renderWithProviders(page());
      const style = StyleSheet.flatten(view.UNSAFE_getByType(ScrollView).props.contentContainerStyle);
      view.unmount();
      return style.paddingBottom;
    };
    const ended = spot({ expiresAt: new Date(Date.now() - 1_000).toISOString() });
    expect(room(ended)).toBe(room(spot()));
  });

  it.each([
    ['a spot that was never shown', () => gone()],
    ['the viewer’s own spot', () => gone(spot({ viewerOwnsSpot: true }))],
  ])('offers none for %s', (_what, answer) => {
    mockAnswer.mockReturnValue(answer());
    renderWithProviders(page());
    expect(screen.queryByText(tr['spot.report'])).toBeNull();
  });
});
