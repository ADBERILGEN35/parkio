import { ScrollView, StyleSheet } from 'react-native';
import { screen, within } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { Button } from '../Button';
import { OptionSheet } from '../OptionSheet';
import { Sheet } from '../Sheet';

const OPTIONS = [
  { value: 'first', label: 'First answer' },
  { value: 'last', label: 'Last answer' },
];

const styleOf = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style);

/** With large system text the panel grew past the bottom of the screen, and the last answer with it. */
describe('OptionSheet with large text', () => {
  it('shrinks with the screen, and leaves the status bar and a strip to close it free', () => {
    renderWithProviders(<OptionSheet visible title="Question" options={OPTIONS} onClose={jest.fn()} onSelect={jest.fn()} />);

    expect(styleOf('sheet-panel').flexShrink).toBe(1);
    // The test harness has a 47 px top inset.
    expect(styleOf('sheet-backdrop-slot').minHeight).toBe(47 + 44);
  });

  it('scrolls the hint with the answers, so that a long hint does not take their room', () => {
    renderWithProviders(
      <OptionSheet visible title="Question" hint="A long hint" options={OPTIONS} onClose={jest.fn()} onSelect={jest.fn()} />,
    );

    const list = within(screen.UNSAFE_getByType(ScrollView));
    expect(list.getByText('A long hint')).toBeOnTheScreen();
    expect(list.getByText('Last answer')).toBeOnTheScreen();
  });

  it('leaves a sheet that does not scroll as it is', () => {
    renderWithProviders(
      <Sheet visible title="Form" onClose={jest.fn()}>
        <Button label="Send" onPress={jest.fn()} />
      </Sheet>,
    );

    expect(styleOf('sheet-panel').flexShrink).toBeUndefined();
    expect(styleOf('sheet-backdrop-slot').minHeight).toBeUndefined();
  });
});
