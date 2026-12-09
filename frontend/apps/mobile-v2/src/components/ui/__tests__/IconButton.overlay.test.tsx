import { StyleSheet } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { IconButton } from '../IconButton';

/**
 * Camera controls sit on a dark live image in both themes. The light theme's ink on the dark disc
 * was nearly invisible (#0B1C30 on rgba(11,22,38,0.55)).
 */
describe('IconButton on a camera image', () => {
  it('draws a light icon on a dark disc in the light theme', () => {
    renderWithProviders(<IconButton icon="close" variant="overlay" accessibilityLabel="Kapat" />);

    const icon = screen.UNSAFE_getByType(MaterialCommunityIcons);
    expect(icon.props.color).toBe('#FFFFFF');
    const disc = StyleSheet.flatten(screen.getByRole('button', { name: 'Kapat' }).props.style);
    expect(disc.backgroundColor).toBe('rgba(11,22,38,0.55)');
  });
});
