import { screen } from '@testing-library/react-native';
import type { PublicSpot } from '@parkio/types';
import { translations } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { darkTheme, lightTheme } from '@/theme/tokens';
import { SpotCard } from '../SpotCard';
import { isOpenSpot, statusVisual } from '../statusVisuals';

/** A spot whose values a newer server added: this build does not know one of them. */
const spot = (overrides: Record<string, unknown> = {}): PublicSpot =>
  ({
    id: '0b8f6c3a-0000-4000-8000-000000000001',
    mediaId: 'media-1',
    latitude: 38.43,
    longitude: 27.14,
    addressText: 'Örnek sokak',
    suitableVehicleTypes: ['SEDAN', 'ADDED_LATER'],
    parkingContext: 'ADDED_LATER',
    legalStatus: 'ADDED_LATER',
    violationReasons: [],
    status: 'ADDED_LATER',
    viewerOwnsSpot: true,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 12 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  }) as unknown as PublicSpot;

describe('a spot with values this build does not know', () => {
  it('is a card like any other, in words, and not an open place', () => {
    renderWithProviders(<SpotCard spot={spot()} photoUri={null} onPress={jest.fn()} />);

    screen.getByText('Durumu bilinmiyor');
    const label = screen.getByRole('button').props.accessibilityLabel as string;
    expect(label).toMatch(/^Örnek sokak, Durumu bilinmiyor, /);
    // Closed: no countdown, and no "time left" for a screen reader.
    expect(label).not.toMatch(/kaldı/);
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/ADDED_LATER/);
    expect(isOpenSpot(spot())).toBe(false);
  });

  it.each([
    ['light', lightTheme],
    ['dark', darkTheme],
  ])('has a neutral picture in the %s theme', (_name, theme) => {
    const visual = statusVisual(spot().status, theme);
    expect(visual).toEqual({
      icon: 'help-circle-outline',
      fg: theme.colors.onSurfaceVariant,
      bg: expect.stringMatching(/^#/),
    });
  });

  it('has a word for the status in both languages', () => {
    for (const texts of Object.values(translations)) {
      expect(texts['status.UNKNOWN']).toBeTruthy();
    }
  });
});
