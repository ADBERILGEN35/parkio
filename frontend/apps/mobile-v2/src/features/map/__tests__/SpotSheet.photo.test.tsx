import type { PublicSpot } from '@parkio/types';
import React from 'react';
import { Image } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotSheet } from '../SpotSheet';

const mockRefetch = jest.fn();
const mockPhotoByCall: { original?: string } = {};
const mockPhotoCalls: unknown[][] = [];
const mockSheetChange: { current?: (index: number) => void } = {};
const mockPhoto = { current: { data: 'https://photos.example.test/spot.jpg', isError: false } };

jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: (...args: unknown[]) => {
    mockPhotoCalls.push(args);
    const options = args[1] as { variant?: string; enabled?: boolean } | undefined;
    if (options?.variant !== 'small') {
      // The original read: nothing until enabled, then the original link when a test sets one.
      const data = options?.enabled && mockPhotoByCall.original ? mockPhotoByCall.original : undefined;
      return { data, isError: false, refetch: mockRefetch };
    }
    return { ...mockPhoto.current, refetch: mockRefetch };
  },
}));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));
jest.mock('@gorhom/bottom-sheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactNative = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactLocal = require('react');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(
      ({ children, onChange }: { children: React.ReactNode; onChange?: (index: number) => void }, _ref: unknown) => {
        mockSheetChange.current = onChange;
        return <ReactNative.View testID="spot-sheet">{children}</ReactNative.View>;
      },
    ),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});

const spot: PublicSpot = {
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
  expiresAt: '2999-01-01T00:00:00Z',
  createdAt: '2026-12-09T10:00:00Z',
  updatedAt: '2026-12-09T10:00:00Z',
};

function renderSheet() {
  return renderWithProviders(
    <SpotSheet spot={spot} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} closeOnBack={false} />,
  );
}

describe('SpotSheet photo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPhoto.current = { data: 'https://photos.example.test/spot.jpg', isError: false };
  });

  it('says the photo cannot be shown and offers a retry when it does not load', () => {
    renderSheet();
    const images = screen.UNSAFE_getAllByType(Image);
    images.forEach((image) => fireEvent(image, 'error'));
    expect(screen.getAllByLabelText(tr['spot.photo.brokenLabel']).length).toBeGreaterThan(0);
    fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('says so when the photo link itself could not be fetched', () => {
    mockPhoto.current = { data: null as unknown as string, isError: true };
    renderSheet();
    expect(screen.getAllByLabelText(tr['spot.photo.brokenLabel']).length).toBeGreaterThan(0);
  });

  it('asks for the small copy while collapsed, and the original once expanded', () => {
    mockPhotoCalls.length = 0;
    renderSheet();
    // One small read for the peek, the original not asked for yet.
    expect(mockPhotoCalls.slice(-2)).toEqual([
      [spot.id, { variant: 'small' }],
      [spot.id, { enabled: false }],
    ]);
    act(() => mockSheetChange.current?.(1));
    expect(mockPhotoCalls.slice(-2)).toEqual([
      [spot.id, { variant: 'small' }],
      [spot.id, { enabled: true }],
    ]);
  });

  it('goes back to the small copy after a collapse and for the next spot', () => {
    mockPhotoCalls.length = 0;
    const view = renderSheet();
    act(() => mockSheetChange.current?.(1));
    act(() => mockSheetChange.current?.(0));
    expect(mockPhotoCalls.at(-1)).toEqual([spot.id, { enabled: false }]);

    act(() => mockSheetChange.current?.(1));
    const other = { ...spot, id: '0b8f6c3a-0000-4000-8000-000000000020' };
    view.rerender(
      <SpotSheet spot={other} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} closeOnBack={false} />,
    );
    expect(mockPhotoCalls.slice(-2)).toEqual([
      [other.id, { variant: 'small' }],
      [other.id, { enabled: false }],
    ]);
  });

  it('shows the original in the expanded photo once it has loaded', () => {
    mockPhoto.current = { data: 'https://photos.example.test/small.jpg', isError: false };
    mockPhotoByCall.original = 'https://photos.example.test/original.jpg';
    renderSheet();
    act(() => mockSheetChange.current?.(1));
    const uris = screen.UNSAFE_getAllByType(Image).map((image) => (image.props.source as { uri: string }).uri);
    expect(uris).toContain('https://photos.example.test/small.jpg');
    expect(uris).toContain('https://photos.example.test/original.jpg');
    mockPhotoByCall.original = undefined;
  });
});
