import { fireEvent } from '@testing-library/react-native';
import type { ParkingSessionResponse, PublicSpot } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { liveRegionOf } from '@/test/screenReader';

const mockSpotId = '0b8f6c3a-0000-4000-8000-000000000001';
const mockRecordId = '0b8f6c3a-0000-4000-8000-0000000000c1';
const mockSpot = jest.fn<PublicSpot | undefined, []>();
const mockActive = jest.fn<
  { data: ParkingSessionResponse | null | undefined; isPending: boolean; isError?: boolean; refetch?: () => void },
  []
>(() => ({ data: null, isPending: false }));
const mockSpotOptions: { refetchInterval?: unknown }[] = [];
const mockMySpotsOptions: { enabled?: boolean }[] = [];
const mockActionProps: Record<string, unknown>[] = [];
const mockClaimAnswer = jest.fn<PublicSpot | undefined, []>(() => undefined);
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: mockSpotId }),
  useRouter: () => ({ back: jest.fn(), push: mockPush, replace: jest.fn(), canGoBack: () => true }),
}));

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return {
    ...actual,
    useQuery: (options: { queryKey: readonly unknown[]; enabled?: boolean }) => {
      const key = options.queryKey.join('/');
      if (key.includes('/media-access-url')) return { data: undefined };
      if (key.endsWith('/own')) return { data: undefined, refetch: jest.fn() };
      if (key.endsWith('/vehicle')) return { data: undefined };
      if (key.includes('my-spots')) {
        mockMySpotsOptions.push(options);
        return { data: [], refetch: jest.fn(), isPending: false, fetchStatus: 'idle' };
      }
      if (key.includes('sessions/active')) return mockActive();
      mockSpotOptions.push(options as { refetchInterval?: unknown });
      return {
        data: mockSpot(),
        isError: false,
        error: null,
        isPending: false,
        fetchStatus: 'idle',
        refetch: jest.fn(),
      };
    },
  };
});

const mockMapProps: Record<string, unknown>[] = [];
jest.mock('@/features/map/MapSurface', () => ({
  MapSurface: (props: Record<string, unknown>) => {
    mockMapProps.push(props);
    return null;
  },
}));
jest.mock('@/features/spots/SpotActions', () => {
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    SpotActions: (props: Record<string, unknown> & { onClaimed?: (claimed?: unknown) => void }) => {
      mockActionProps.push(props);
      return (
        <Pressable onPress={() => props.onClaimed?.(mockClaimAnswer())}>
          <Text>mock-claim</Text>
        </Pressable>
      );
    },
  };
});
jest.mock('@/features/parking/ActiveParkingSessionBanner', () => {
  const { Text } = jest.requireActual('react-native');
  return { ActiveParkingSessionBanner: () => <Text>mock-active-session</Text> };
});

import SpotDetailScreen from '../../../../app/(main)/spots/[id]';

function spot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  const now = Date.now();
  return {
    id: mockSpotId,
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'VERIFIED',
    createdAt: new Date(now - 5 * 60_000).toISOString(),
    expiresAt: new Date(now + 40 * 60_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

function activeRecord(id: string): ParkingSessionResponse {
  return {
    id,
    status: 'ACTIVE',
    parkingSource: 'COMMUNITY',
    startedAt: new Date().toISOString(),
    endedAt: null,
    latitude: 38.43,
    longitude: 27.14,
    estimatedFee: null,
    lastConfirmedAt: null,
    completionType: null,
    spotId: mockSpotId,
  };
}

function lastRefetchInterval(data: PublicSpot | undefined): unknown {
  const interval = mockSpotOptions[mockSpotOptions.length - 1]?.refetchInterval;
  return typeof interval === 'function' ? interval({ state: { data, error: null } }) : interval;
}

beforeEach(() => {
  mockSpot.mockReset();
  mockActive.mockReset();
  mockActive.mockReturnValue({ data: null, isPending: false });
  mockClaimAnswer.mockReset();
  mockSpotOptions.length = 0;
  mockMySpotsOptions.length = 0;
  mockActionProps.length = 0;
  mockPush.mockReset();
});

/** D-B1 / C4: one report keeps the spot listed and claimable, with the doubt named. */
describe('SpotDetailScreen with a community warning', () => {
  it('names the doubt, keeps the countdown and offers the actions', () => {
    mockSpot.mockReturnValue(spot({ status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' }));
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    getByText(tr['spot.warning.MAYBE_TAKEN']);
    expect(queryByText(tr['spot.suspicious.body'])).toBeNull();
    getByText(/kaldı$/);
    getByText('mock-claim');
    expect(mockActionProps[mockActionProps.length - 1]).toMatchObject({
      communityWarning: 'MAYBE_TAKEN',
    });
  });

  it('keeps today’s closed view for a suspicious spot without a warning (older server)', () => {
    mockSpot.mockReturnValue(spot({ status: 'SUSPICIOUS' }));
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    getByText(tr['spot.suspicious.body']);
    expect(queryByText('mock-claim')).toBeNull();
    expect(queryByText(/kaldı$/)).toBeNull();
  });

  // An installed app outlives the server's next status: what it cannot name, it does not offer.
  it('shows a spot of a status this build does not know as closed, without actions', () => {
    mockSpot.mockReturnValue(spot({ status: 'ADDED_LATER' as PublicSpot['status'] }));
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    getByText(tr['status.UNKNOWN']);
    expect(queryByText(/ADDED_LATER/)).toBeNull();
    expect(queryByText('mock-claim')).toBeNull();
    expect(queryByText(/kaldı$/)).toBeNull();
  });
});

/** C28 item 2: the answer's owner flag replaces the reads of the caller's own spots. */
describe('SpotDetailScreen owner flag', () => {
  it('does not read the own spots for a spot the answer says is not the viewer’s', () => {
    mockSpot.mockReturnValue(spot({ viewerOwnsSpot: false }));
    renderWithProviders(<SpotDetailScreen />);
    expect(mockMySpotsOptions.every((options) => options.enabled === false)).toBe(true);
    expect(mockActionProps[mockActionProps.length - 1]).toMatchObject({ viewerOwnsSpot: false });
  });

  it('reads them as before when the flag is null or absent', () => {
    mockSpot.mockReturnValue(spot({ viewerOwnsSpot: null }));
    renderWithProviders(<SpotDetailScreen />);
    expect(mockMySpotsOptions.some((options) => options.enabled !== false)).toBe(true);
  });

  it('shows the owner view when the answer says the viewer owns the spot', () => {
    mockSpot.mockReturnValue(spot({ viewerOwnsSpot: true }));
    const { queryByText } = renderWithProviders(<SpotDetailScreen />);
    // No actions for one's own spot, even before the own-spot list knows it.
    expect(queryByText('mock-claim')).toBeNull();
  });
});

/** D-H2 (C28 item 1): the driver who claimed the spot can open it again. */
describe('SpotDetailScreen for the driver who claimed the spot', () => {
  const claimed = () =>
    spot({
      status: 'FILLED',
      parkingSessionId: mockRecordId,
      claimUndoableUntil: new Date(Date.now() + 4 * 60_000).toISOString(),
      // As stored (#1006): the countdown follows the status, not this.
      expiresAt: new Date(Date.now() + 40 * 60_000).toISOString(),
    });

  it('shows the taken spot with the running record, without a countdown or actions', () => {
    mockSpot.mockReturnValue(claimed());
    mockActive.mockReturnValue({ data: activeRecord(mockRecordId), isPending: false });
    const { getByTestId, getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    expect(getByTestId('spot-claimed-by-viewer')).toBeTruthy();
    getByText(tr['spot.claimed.body']);
    getByText('mock-active-session');
    getByText(tr['status.FILLED']);
    expect(queryByText(/kaldı$/)).toBeNull();
    expect(queryByText('mock-claim')).toBeNull();
    expect(queryByText(tr['spot.filled.body'])).toBeNull();
    expect(queryByText(tr['spot.notFound'])).toBeNull();
  });

  it('links to the parking history once that record has ended', () => {
    mockSpot.mockReturnValue(claimed());
    mockActive.mockReturnValue({ data: null, isPending: false });
    const { getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    getByText(tr['spot.claimed.ended']);
    expect(queryByText('mock-active-session')).toBeNull();
    fireEvent.press(getByText(tr['spot.claimed.historyCta']));
    expect(mockPush).toHaveBeenCalledWith('/(main)/profile/parking-history');
  });

  // Review N5: a failed read of the record said it had ended.
  it('says the record could not be checked, with a retry, when its read fails', () => {
    const refetch = jest.fn();
    mockSpot.mockReturnValue(claimed());
    mockActive.mockReturnValue({ data: undefined, isPending: false, isError: true, refetch });
    const { getByTestId, getByText, queryByText } = renderWithProviders(<SpotDetailScreen />);
    expect(liveRegionOf(getByTestId('spot-claimed-record-failed'))).toHaveTextContent(
      tr['spot.claimed.recordFailed'],
    );
    expect(queryByText(tr['spot.claimed.ended'])).toBeNull();
    expect(queryByText(tr['spot.claimed.historyCta'])).toBeNull();
    fireEvent.press(getByText(tr['common.retry']));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('stops polling the spot for its claimer', () => {
    mockSpot.mockReturnValue(claimed());
    renderWithProviders(<SpotDetailScreen />);
    expect(lastRefetchInterval(claimed())).toBe(false);
    expect(lastRefetchInterval(spot())).toBe(30_000);
  });

  it('shows the claimer view from the claim answer instead of the old empty page', () => {
    mockSpot.mockReturnValue(spot());
    mockClaimAnswer.mockReturnValue(claimed());
    const { getByText, queryByText, queryClient } = renderWithProviders(<SpotDetailScreen />);
    fireEvent.press(getByText('mock-claim'));
    expect(queryClient.getQueryData(['parking', 'spot', mockSpotId])).toMatchObject({
      parkingSessionId: mockRecordId,
    });
    // The empty "you parked here" page is only for a claim answer without a record (older server).
    expect(queryByText(tr['spot.claimed.cta'])).toBeNull();
  });

  it('keeps the old page when the claim answer names no record (older server)', () => {
    mockSpot.mockReturnValue(spot());
    mockClaimAnswer.mockReturnValue(spot({ status: 'FILLED' }));
    const { getByText } = renderWithProviders(<SpotDetailScreen />);
    fireEvent.press(getByText('mock-claim'));
    getByText(tr['spot.claimed.cta']);
  });
});

it('shows the place on a map that cannot be dragged away from its pin', () => {
  mockSpot.mockReturnValue(spot());
  renderWithProviders(<SpotDetailScreen />);
  expect(mockMapProps.at(-1)).toMatchObject({ interactive: false });
});

/** MM-14: no answer says so for up to half a minute, and none at all without a network. */
it('offers nothing on a spot whose time ran out since the last answer', () => {
  mockSpot.mockReturnValue(spot({ expiresAt: new Date(Date.now() - 1_000).toISOString() }));
  const view = renderWithProviders(<SpotDetailScreen />);
  expect(view.getAllByText(/Süresi doldu/).length).toBeGreaterThan(0);
  expect(view.queryByText('mock-claim')).toBeNull();
});
