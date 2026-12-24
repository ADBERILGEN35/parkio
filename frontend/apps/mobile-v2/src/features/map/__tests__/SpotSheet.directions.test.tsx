import type { PublicSpot } from '@parkio/types';
import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as Linking from 'expo-linking';
import { en, tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { trackNavigationStarted } from '@/services/spaTelemetry';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotSheet } from '../SpotSheet';

const mockSnapPoints: { current: (string | number)[] } = { current: [] };
const mockWindow = { current: { width: 360, height: 640, scale: 3, fontScale: 1 } };

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindow.current,
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('@/services/spaTelemetry', () => ({ trackNavigationStarted: jest.fn() }));
jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: () => ({ data: undefined, isError: false, refetch: jest.fn() }),
}));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));
jest.mock('@/services/api', () => ({
  parkingApi: { getMySpots: jest.fn(() => new Promise(() => undefined)), getMySpot: jest.fn() },
}));
jest.mock('@gorhom/bottom-sheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(
      (
        { children, snapPoints }: { children: React.ReactNode; snapPoints: (string | number)[] },
        _ref: unknown,
      ) => {
        mockSnapPoints.current = snapPoints;
        return <ReactNative.View testID="spot-sheet">{children}</ReactNative.View>;
      },
    ),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});

const openURL = Linking.openURL as jest.Mock;

function makeSpot(overrides: Partial<PublicSpot> = {}): PublicSpot {
  return {
    id: '0b8f6c3a-0000-4000-8000-000000000010',
    mediaId: '0b8f6c3a-0000-4000-8000-000000000011',
    latitude: 38.424,
    longitude: 27.143,
    addressText: 'Örnek Sokak',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    viewerOwnsSpot: false,
    expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
    createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  };
}

function renderSheet(spot: PublicSpot) {
  return renderWithProviders(
    <ToastProvider>
      <SpotSheet spot={spot} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} closeOnBack={false} />
    </ToastProvider>,
  );
}

/** PG-1: a driver who opens the free place of somebody else wants to drive there. */
describe('SpotSheet directions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    openURL.mockResolvedValue(undefined);
    mockWindow.current = { width: 360, height: 640, scale: 3, fontScale: 1 };
  });

  it('opens directions to a live spot of another driver, and counts the start without the place', async () => {
    renderSheet(makeSpot());
    const button = screen.getByRole('button', { name: tr['spot.directions'] });
    expect(button.props.accessibilityHint).toBe(tr['map.municipal.openInMapsHint']);
    fireEvent.press(button);

    await waitFor(() =>
      expect(openURL.mock.calls).toEqual([
        ['https://www.google.com/maps/dir/?api=1&destination=38.424%2C27.143'],
      ]),
    );
    expect((trackNavigationStarted as jest.Mock).mock.calls).toEqual([['COMMUNITY_SPOT']]);
  });

  it('names it the same way as the web', () => {
    expect(tr['spot.directions']).toBe('Yol tarifi');
    expect(en['spot.directions']).toBe('Directions');
  });

  it('says so when neither a map app nor a browser opens', async () => {
    openURL.mockRejectedValue(new Error('No Activity found to handle Intent'));
    renderSheet(makeSpot({ status: 'VERIFIED' }));
    fireEvent.press(screen.getByRole('button', { name: tr['spot.directions'] }));
    expect(await screen.findByText(tr['map.municipal.openInMapsFailed'])).toBeTruthy();
  });

  it('keeps it for a spot that one driver reported and that is still listed', () => {
    renderSheet(makeSpot({ status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' }));
    expect(screen.getByRole('button', { name: tr['spot.directions'] })).toBeTruthy();
  });

  it.each<[string, Partial<PublicSpot>]>([
    ['the own spot', { viewerOwnsSpot: true }],
    ['a taken spot', { status: 'FILLED' }],
    ['an expired spot', { status: 'EXPIRED' }],
    ['a spot whose time ran out since the last answer', { expiresAt: new Date(Date.now() - 1_000).toISOString() }],
    ['a reported spot that left the map', { status: 'SUSPICIOUS', communityWarning: null }],
    ['a spot whose owner is not known yet (older server)', { viewerOwnsSpot: null }],
  ])('does not offer it for %s', (_reason, change) => {
    renderSheet(makeSpot(change));
    expect(screen.queryByRole('button', { name: tr['spot.directions'] })).toBeNull();
  });

  it('opens high enough to show the button, also with large system text', () => {
    renderSheet(makeSpot({ viewerOwnsSpot: true }));
    expect(mockSnapPoints.current[0]).toBe(176);

    renderSheet(makeSpot());
    // One more line: the button (44) and the space above it (12).
    expect(mockSnapPoints.current[0]).toBe(176 + 56);

    // At 200 % the two title lines (22 each) and the status line (18) take twice their height.
    mockWindow.current = { ...mockWindow.current, fontScale: 2 };
    renderSheet(makeSpot());
    expect(mockSnapPoints.current[0]).toBe(176 + 56 + 62);
  });
});
