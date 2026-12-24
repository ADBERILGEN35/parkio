import { screen } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SegmentedControl } from '../SegmentedControl';

// Half the width of a phone is too little for this one on a single line with a larger text.
it('shows a long label in full', () => {
  const label = en['reports.tab.penalties'];
  renderWithProviders(<SegmentedControl options={[{ value: 'a', label }]} value="a" onChange={jest.fn()} />);
  expect(screen.getByText(label).props.numberOfLines).toBeUndefined();
});
