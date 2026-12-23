import { screen } from '@testing-library/react-native';
import type { PublicSpot } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotCard } from '../SpotCard';

const spot = (overrides: Partial<PublicSpot> = {}): PublicSpot =>
  ({
    id: '0b8f6c3a-0000-4000-8000-000000000001',
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    viewerOwnsSpot: true,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 12 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  }) as PublicSpot;

/** MM-20 (a): the card is one button, so a screen reader says its label and nothing else. */
describe('what a screen reader says of a spot card', () => {
  const label = () => screen.getByRole('button').props.accessibilityLabel as string;

  it('names state, time left, age, distance and the counts of the owner', () => {
    renderWithProviders(
      <SpotCard
        spot={spot()}
        photoUri={null}
        distanceMeters={250}
        onPress={jest.fn()}
        footerLabel="2 doğrulama, %80 güven"
      />,
    );
    expect(label()).toMatch(/^Örnek sokak, Aktif, /);
    for (const part of [/12 dk kaldı/, /5 dk önce/, /250 m/, /2 doğrulama, %80 güven$/]) {
      expect(label()).toMatch(part);
    }
  });

  it('gives an ended spot no time left', () => {
    renderWithProviders(<SpotCard spot={spot({ status: 'FILLED' })} photoUri={null} onPress={jest.fn()} />);
    expect(label()).toMatch(/^Örnek sokak, Dolu, /);
    expect(label()).not.toMatch(/kaldı/);
  });
});
