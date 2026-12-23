import { AccessibilityInfo } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { WizardProgress } from '@/components/ui/WizardProgress';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { DetailsStep } from '../steps/DetailsStep';

/** MM-20 (b): each of these rows is one button, read by its label alone. */
it('names the address and the chosen place type on the details step', () => {
  act(() => {
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setAddressText('Örnek sokak 5');
  });
  renderWithProviders(<DetailsStep onEditLocation={jest.fn()} />);
  expect(screen.getByLabelText('Konum, Örnek sokak 5')).toBeOnTheScreen();
  expect(screen.getByLabelText(/^.+, Cadde parkı$/)).toBeOnTheScreen();
});

/** MM-20 (d): the active step differed by colour only, and nothing said that it had changed. */
it('marks the active step and says a new one', () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const steps = ['Fotoğraf', 'Konum', 'Detaylar', 'Önizleme'];
  const view = renderWithProviders(<WizardProgress steps={steps} activeIndex={0} />);
  expect(say).not.toHaveBeenCalled();
  view.rerender(<WizardProgress steps={steps} activeIndex={1} />);
  expect(say.mock.calls).toEqual([['2 / 4, Konum']]);
  expect(screen.getByText('Konum')).toBeSelected();
  expect(screen.getByText('Fotoğraf')).not.toBeSelected();
  say.mockRestore();
});
