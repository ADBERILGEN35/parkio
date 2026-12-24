import type { PublicSpot } from '@parkio/types';
import React from 'react';
import { screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotSheet } from '../SpotSheet';

const mockActionProps: Record<string, unknown>[] = [];

jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: () => ({ data: undefined, isError: false, refetch: jest.fn() }),
}));
jest.mock('@/features/spots/SpotActions', () => ({
  SpotActions: (props: Record<string, unknown>) => {
    mockActionProps.push(props);
    return null;
  },
}));
jest.mock('@gorhom/bottom-sheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => (
      <ReactNative.View testID="spot-sheet">{children}</ReactNative.View>
    )),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});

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
    status: 'SUSPICIOUS',
    expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
    createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  };
}

function renderSheet(spot: PublicSpot) {
  return renderWithProviders(
    <SpotSheet spot={spot} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} closeOnBack={false} />,
  );
}

/** D-B1 (C4): the map sheet of a spot one driver reported. */
describe('SpotSheet community warning', () => {
  beforeEach(() => {
    mockActionProps.length = 0;
  });

  it('names the doubt in the peek and in full, keeps the countdown and passes it to the actions', () => {
    renderSheet(makeSpot({ communityWarning: 'REPORTED_RISKY', viewerOwnsSpot: false }));
    expect(screen.getByText(new RegExp(`^${tr['spot.warningShort.REPORTED_RISKY']}`))).toBeTruthy();
    expect(screen.getByTestId('spot-sheet-warning')).toBeTruthy();
    expect(screen.getByText(tr['spot.warning.REPORTED_RISKY'])).toBeTruthy();
    expect(screen.getByText(/^\d{2}:\d{2}$/)).toBeTruthy();
    expect(mockActionProps[mockActionProps.length - 1]).toMatchObject({
      communityWarning: 'REPORTED_RISKY',
      viewerOwnsSpot: false,
    });
  });

  // MM-12: without the place, a claim whose answer was lost cannot be recognised as made.
  it('gives the actions the place of the spot', () => {
    renderSheet(makeSpot({ status: 'ACTIVE' }));
    expect(mockActionProps.at(-1)).toMatchObject({ position: { latitude: 38.424, longitude: 27.143 } });
  });

  it('keeps the plain suspicious sheet without a countdown when the server sends no warning', () => {
    renderSheet(makeSpot());
    expect(screen.queryByTestId('spot-sheet-warning')).toBeNull();
    expect(screen.getByText(new RegExp(`^${tr['status.SUSPICIOUS']}`))).toBeTruthy();
    expect(screen.queryByText(/^\d{2}:\d{2}$/)).toBeNull();
  });

  // An installed app outlives the server's next status: what it cannot name, it does not offer.
  it('shows a spot of a status this build does not know as closed, without actions', () => {
    renderSheet(makeSpot({ status: 'ADDED_LATER' as PublicSpot['status'] }));
    expect(screen.getByText(new RegExp(`^${tr['status.UNKNOWN']}`))).toBeTruthy();
    expect(screen.queryByText(/ADDED_LATER/)).toBeNull();
    expect(screen.queryByText(/^\d{2}:\d{2}$/)).toBeNull();
    expect(mockActionProps).toHaveLength(0);
  });
});
