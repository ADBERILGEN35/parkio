import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { usePreviewFocus } from './usePreviewFocus';

const nothing = () => undefined;
const noFallback = () => null;

/** A page whose card comes and goes with the answers. */
function Page() {
  const [shown, setShown] = useState(false);
  const { pageRef, attachPreview, moveFocusToPreview } = usePreviewFocus({
    cardKey: shown ? 'card' : null,
    onClose: nothing,
    fallback: noFallback,
  });
  return (
    <div ref={pageRef}>
      <input aria-label="Search" defaultValue="Konak" />
      <button type="button" onClick={() => moveFocusToPreview(null, true)}>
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

it('takes the focus to an awaited card once, not each time it comes back', () => {
  render(<Page />);
  const press = (name: string) => act(() => screen.getByRole('button', { name }).click());
  const field = screen.getByRole('textbox', { name: 'Search' });
  field.focus();

  press('Choose');
  expect(field).toHaveFocus();
  press('Answer');
  expect(screen.getByRole('group')).toHaveFocus();

  // Back in the field, with the text as it was, while the card goes and comes again.
  field.focus();
  press('Answer');
  expect(screen.queryByRole('group')).not.toBeInTheDocument();
  press('Answer');
  expect(screen.getByRole('group')).toBeInTheDocument();
  expect(field).toHaveFocus();
});
