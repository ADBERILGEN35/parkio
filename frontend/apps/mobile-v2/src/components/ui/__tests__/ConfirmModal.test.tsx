import { StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ConfirmModal } from '../ConfirmModal';

/** MM-21: with the largest text size a dialog is higher than a small phone. */
describe('ConfirmModal on a small screen', () => {
  it('stays inside the window: the text scrolls and the buttons stay below it', () => {
    renderWithProviders(
      <ConfirmModal
        visible
        title="Synthetic question?"
        body="A long explanation."
        confirmLabel="Yes"
        cancelLabel="No"
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    const scroll = screen.getByTestId('confirm-scroll');
    expect(scroll).toContainElement(screen.getByText('Synthetic question?'));
    expect(scroll).toContainElement(screen.getByText('A long explanation.'));
    expect(scroll).not.toContainElement(screen.getByText('Yes'));
    expect(scroll).not.toContainElement(screen.getByText('No'));
    expect(StyleSheet.flatten(scroll.props.style)).toMatchObject({ flexGrow: 0, flexShrink: 1 });
    expect(StyleSheet.flatten(screen.getByTestId('confirm-card').props.style)).toMatchObject({ maxHeight: '100%' });
  });

  // AY-19: with a name of its own the card was a stop that said the title, and the title was the next one.
  it('has its title as heading, and no second name on the card', () => {
    renderWithProviders(
      <ConfirmModal
        visible
        title="Synthetic question?"
        body="A long explanation."
        confirmLabel="Yes"
        cancelLabel="No"
        onConfirm={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(screen.getByRole('header')).toHaveTextContent('Synthetic question?');
    expect(screen.queryAllByLabelText('Synthetic question?')).toHaveLength(0);
  });
});
