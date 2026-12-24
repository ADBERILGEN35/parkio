import { AccessibilityInfo } from 'react-native';
import { act, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MapListToggle } from '../MapListToggle';

/** The system says in its own time whether a screen reader runs, and tells of each change. */
function system() {
  let answer: (on: boolean) => void = () => undefined;
  let tell: (on: boolean) => void = () => undefined;
  const remove = jest.fn();
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
    event: string,
    listener: (on: boolean) => void,
  ) => {
    if (event !== 'screenReaderChanged') return { remove: jest.fn() };
    tell = listener;
    return { remove };
  }) as never);
  return {
    answers: (on: boolean) => act(async () => answer(on)),
    changesTo: (on: boolean) => act(() => tell(on)),
    remove,
  };
}

const show = (open: boolean) =>
  renderWithProviders(<MapListToggle open={open} fits={false} onPress={() => undefined} />);
const button = (name: string) => screen.queryByRole('button', { name });

/** AY-21: on a small screen with large text the cards over the map reach down to the button. */
describe('the button for the list, where it does not fit', () => {
  afterEach(() => jest.restoreAllMocks());

  it('comes for a screen reader that runs already, and goes with it', async () => {
    const reader = system();
    show(false);
    expect(button('Liste')).not.toBeOnTheScreen();
    await reader.answers(true);
    expect(button('Liste')).toBeOnTheScreen();
    reader.changesTo(false);
    expect(button('Liste')).not.toBeOnTheScreen();
  });

  it('believes a change more than the answer to the question before it', async () => {
    const reader = system();
    show(false);
    reader.changesTo(true);
    await reader.answers(false);
    expect(button('Liste')).toBeOnTheScreen();
  });

  it('is always there as the way back to the map', async () => {
    const reader = system();
    const { unmount } = show(true);
    await reader.answers(false);
    expect(button('Harita')).toBeOnTheScreen();
    unmount();
    expect(reader.remove).toHaveBeenCalledTimes(1);
  });
});
