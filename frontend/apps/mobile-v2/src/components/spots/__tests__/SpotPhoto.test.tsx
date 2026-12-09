import { fireEvent, screen } from '@testing-library/react-native';
import { Image } from 'react-native';
import type { PublicSpot } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SpotCard } from '../SpotCard';
import { SpotPhoto } from '../SpotPhoto';

const spot: PublicSpot = {
  id: 'spot-1',
  mediaId: 'media-1',
  latitude: 38.43,
  longitude: 27.14,
  addressText: 'Synthetic street',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'EXPIRED',
  createdAt: new Date(Date.now() - 30 * 60_000).toISOString(),
  expiresAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  updatedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
} as PublicSpot;

describe('spot photo that cannot be loaded', () => {
  it('shows a broken-image hint on a spot card instead of an empty tile', () => {
    renderWithProviders(<SpotCard spot={spot} photoUri="https://photos.example.test/a.jpg" />);
    fireEvent(screen.UNSAFE_getByType(Image), 'error');
    expect(screen.getByText('Fotoğraf yüklenemedi')).toBeTruthy();
    expect(screen.getByText('image-broken-variant')).toBeTruthy();
    expect(screen.getByLabelText('Yerin fotoğrafı gösterilemiyor')).toBeTruthy();
  });

  it('asks for a new link on retry and shows the new photo', () => {
    const onRetry = jest.fn();
    const view = renderWithProviders(
      <SpotPhoto uri="https://photos.example.test/a.jpg" onRetry={onRetry} />,
    );
    fireEvent(screen.UNSAFE_getByType(Image), 'error');
    fireEvent.press(screen.getByText('Tekrar dene'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    view.rerender(<SpotPhoto uri="https://photos.example.test/b.jpg" onRetry={onRetry} />);
    expect(screen.UNSAFE_getByType(Image).props.source).toEqual({ uri: 'https://photos.example.test/b.jpg' });
  });

  it('offers the retry when the link itself could not be fetched', () => {
    const onRetry = jest.fn();
    renderWithProviders(<SpotPhoto uri={null} linkFailed onRetry={onRetry} />);
    fireEvent.press(screen.getByText('Tekrar dene'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
