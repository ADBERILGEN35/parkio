import type { ParkingStatus, Spot } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SuccessStep } from '../steps/SuccessStep';

function spot(status: ParkingStatus): Spot {
  return {
    id: '0b8f6c3a-0000-0000-0000-000000000020',
    mediaId: '0b8f6c3a-0000-0000-0000-000000000021',
    ownerUserId: '0b8f6c3a-0000-0000-0000-000000000022',
    latitude: 41.01,
    longitude: 29.02,
    addressText: null,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['ANY'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status,
    confidenceScore: 0,
    verificationCount: 0,
    filledReportCount: 0,
    expiresAt: '2026-11-30T12:00:00Z',
    createdAt: '2026-11-30T09:00:00Z',
    updatedAt: '2026-11-30T09:00:00Z',
  };
}

function renderSuccess(status: ParkingStatus) {
  return renderWithProviders(
    <SuccessStep spot={spot(status)} onGoMySpots={() => {}} onBackToMap={() => {}} />,
  );
}

describe('SuccessStep points (#676 SHARE-06)', () => {
  it.each<ParkingStatus>(['PENDING_VALIDATION', 'PENDING_REVIEW'])(
    'a %s spot shows the points as conditional on approval',
    (status) => {
      const { getByText, queryByText } = renderSuccess(status);

      expect(getByText('Yerinizi paylaştınız!')).toBeTruthy();
      expect(getByText('Onaylanınca +5 puan')).toBeTruthy();
      expect(queryByText(/^\+5 puan/)).toBeNull();
      // The lines under the title address the user as "siz" too.
      expect(getByText('Fotoğrafınız doğrulanınca haritada görünecek.')).toBeTruthy();
      expect(getByText('Fotoğrafınız doğrulanıyor')).toBeTruthy();
    },
  );

  it('an ACTIVE spot shows the points as earned', () => {
    const { getByText, queryByText } = renderSuccess('ACTIVE');

    expect(getByText('+5 puan')).toBeTruthy();
    expect(queryByText('Onaylanınca +5 puan')).toBeNull();
  });
});
