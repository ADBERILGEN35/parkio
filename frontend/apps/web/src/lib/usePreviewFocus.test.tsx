import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { usePreviewFocus } from './usePreviewFocus';

const nothing = () => undefined;
const results = (page: HTMLElement) => page.querySelector('h1');

/** A page whose card comes and goes with the answers. */
function Page() {
  const [shown, setShown] = useState(false);
  const { pageRef, attachPreview, moveFocusToPreview } = usePreviewFocus({
    cardKey: shown ? 'card' : null,
    onClose: nothing,
    fallback: results,
  });
  return (
    <div ref={pageRef}>
      <input aria-label="Search" defaultValue="Konak" />
      <h1 tabIndex={-1}>Results</h1>
      <button type="button" onClick={() => moveFocusToPreview(document.activeElement as HTMLElement, true)}>
        Choose
      </button>
      <button type="button" onClick={() => setShown((before) => !before)}>
        Answer
      </button>
      {shown ? (
        <div ref={attachPreview}>
          <div role="group" aria-label="Konak car park" />
        </div>
      ) : null}
    </div>
  );
}

/** Without the focus, which stays where it is. */
const press = (name: string) => act(async () => screen.getByRole('button', { name }).click());

it.each([
  ['the results, not the search field', () => screen.getByRole('textbox'), () => screen.getByRole('heading')],
  ['a button', () => screen.getByRole('button', { name: 'Choose' }), () => screen.getByRole('button', { name: 'Choose' })],
])('leads from a card that goes by itself back to %s', async (_, chosenIn, place) => {
  render(<Page />);
  chosenIn().focus();
  await press('Choose');
  await press('Answer');
  expect(screen.getByRole('group')).toHaveFocus();

  await press('Answer');
  expect(screen.queryByRole('group')).not.toBeInTheDocument();
  expect(place()).toHaveFocus();
});

it('takes the focus to an awaited card once, not each time it comes back', async () => {
  render(<Page />);
  const field = screen.getByRole('textbox', { name: 'Search' });
  field.focus();

  await press('Choose');
  expect(field).toHaveFocus();
  await press('Answer');
  expect(screen.getByRole('group')).toHaveFocus();

  // Back in the field, with the text as it was, while the card goes and comes again.
  field.focus();
  await press('Answer');
  expect(screen.queryByRole('group')).not.toBeInTheDocument();
  await press('Answer');
  expect(screen.getByRole('group')).toBeInTheDocument();
  expect(field).toHaveFocus();
});
