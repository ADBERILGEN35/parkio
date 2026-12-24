import { ActivityIndicator } from 'react-native';
import { screen } from '@testing-library/react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { renderWithProviders } from '@/test/renderWithProviders';
import { IconButton } from '../IconButton';

/** MB-21: "Konumuma git" showed nothing while it waited for a position. */
it('shows a waiting sign in place of the icon, and says so to a screen reader', () => {
  const view = renderWithProviders(<IconButton icon="crosshairs-gps" accessibilityLabel="Konumuma git" busy />);
  expect(screen.getByRole('button', { name: 'Konumuma git' })).toBeBusy();
  expect(screen.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
  expect(screen.UNSAFE_queryByType(MaterialCommunityIcons)).toBeNull();

  view.rerender(<IconButton icon="crosshairs-gps" accessibilityLabel="Konumuma git" />);
  expect(screen.getByRole('button', { name: 'Konumuma git' })).not.toBeBusy();
  expect(screen.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
});
