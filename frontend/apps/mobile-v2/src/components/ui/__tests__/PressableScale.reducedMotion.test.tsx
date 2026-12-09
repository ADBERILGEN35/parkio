import { StyleSheet } from 'react-native';
import * as Reanimated from 'react-native-reanimated';
import { screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { Button } from '../Button';

// The shared mock returns an empty animated style. Here it is evaluated as Reanimated does, and
// kept apart, because on a device an animated style overrides the static style it sits beside.
beforeEach(() => {
  jest
    .spyOn(Reanimated, 'useAnimatedStyle')
    .mockImplementation(((factory: () => object) => ({ __animated: true, ...factory() })) as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function effectiveOpacity(label: string): number {
  const button = screen.getByRole('button', { name: label });
  const styles = ([] as unknown[]).concat(button.props.style).flat(Infinity) as Record<string, unknown>[];
  const animated = styles.find((entry) => entry && entry.__animated);
  const flat = StyleSheet.flatten(styles.filter((entry) => entry !== animated) as object[]) as {
    opacity?: number;
  };
  return (animated?.opacity as number | undefined) ?? flat.opacity ?? 1;
}

/** With "Remove animations" on, a disabled button must still look disabled. */
describe('PressableScale with reduced motion', () => {
  it('keeps a disabled button dimmed', () => {
    renderWithProviders(<Button label="Devam et" onPress={jest.fn()} disabled />);
    expect(effectiveOpacity('Devam et')).toBe(0.45);
  });

  it('leaves an enabled button fully opaque at rest', () => {
    renderWithProviders(<Button label="Devam et" onPress={jest.fn()} />);
    expect(effectiveOpacity('Devam et')).toBe(1);
  });
});
