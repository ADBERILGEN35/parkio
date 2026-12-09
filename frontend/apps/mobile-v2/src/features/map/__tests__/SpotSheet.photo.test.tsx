import type { PublicSpot } from '@parkio/types';
import React from 'react';
import { Image } from 'react-native';
import { fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotSheet } from '../SpotSheet';

const mockRefetch = jest.fn();
const mockPhotoCalls: unknown[][] = [];
const mockPhoto = { current: { data: 'https://photos.example.test/spot.jpg', isError: false } };

jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: (...args: unknown[]) => {
    mockPhotoCalls.push(args);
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
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => (
      <ReactNative.View testID="spot-sheet">{children}</ReactNative.View>
    )),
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

  it('asks for the small copy of the photo on the map card', () => {
    mockPhotoCalls.length = 0;
    renderSheet();
    expect(mockPhotoCalls[0]).toEqual([spot.id, { variant: 'small' }]);
  });
});
