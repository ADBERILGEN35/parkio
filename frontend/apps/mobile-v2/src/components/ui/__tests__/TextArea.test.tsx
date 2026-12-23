import { StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';
import { AppealSheet } from '@/features/moderation/appeal/AppealSheet';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

/** MC-03: a long note scrolls inside its field, so the button under it stays on the screen. */
it('keeps the appeal note at a bounded height however long it is', () => {
  renderWithProviders(
    <AppealSheet
      caseId="case-1"
      note={'Bu karar hatalı. '.repeat(58)}
      onNoteChange={jest.fn()}
      onClose={jest.fn()}
      onSubmit={jest.fn()}
      submitting={false}
    />,
  );
  const style = StyleSheet.flatten(
    screen.getByPlaceholderText(tr['reports.appeal.placeholder']).props.style,
  );
  // Eight lines of 21.
  expect(style.maxHeight).toBe(168);
  expect(style.minHeight).toBeLessThan(style.maxHeight);
});
