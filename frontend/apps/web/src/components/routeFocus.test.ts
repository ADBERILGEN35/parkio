import { act, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusRouteTarget, stopFollowingRouteFocus } from './routeFocus';

/** A page whose heading the next DOM change replaces, as a lazy route replaces its fallback. */
function showPage(heading: string): HTMLElement {
  const page = document.getElementById('page') ?? document.body.appendChild(document.createElement('div'));
  page.id = 'page';
  const h1 = document.createElement('h1');
  h1.textContent = heading;
  page.replaceChildren(h1);
  return h1;
}

/** Changes the DOM and lets the follower's MutationObserver see it. */
async function mutate(change: () => void) {
  await act(async () => {
    change();
  });
}

afterEach(() => {
  stopFollowingRouteFocus();
  document.body.replaceChildren();
});

/** #755: the follower's own stop paths, apart from a key press. */
describe('focusRouteTarget follows the page while it loads', () => {
  it('stops once focus moves to another element, with no key event', async () => {
    const nav = document.body.appendChild(document.createElement('nav'));
    const link = nav.appendChild(document.createElement('a'));
    link.href = '/map';
    link.textContent = 'Map';
    const loading = showPage('Loading…');
    focusRouteTarget();
    expect(loading).toHaveFocus();

    // A screen reader or a script moves focus: no key or pointer event.
    link.focus();
    await mutate(() => showPage('Still loading…'));
    expect(link).toHaveFocus();

    // Focus then falls to <body>; a follower still running would give it to the page.
    link.blur();
    await mutate(() => showPage('Your profile'));
    expect(document.body).toHaveFocus();
  });

  // #771: since #761 a pointer press is the only event that ends following. A click on a part of the
  // page that takes no focus must not have focus pulled back to the page when the chunk arrives.
  it('stops on a pointer press, which leaves focus where it was', async () => {
    showPage('Loading…');
    focusRouteTarget();
    await mutate(() => showPage('Still loading…'));
    expect(document.activeElement?.textContent).toBe('Still loading…');

    // The press does not move focus, so the focus check alone would not end following.
    fireEvent.pointerDown(document.body);
    expect(document.activeElement?.textContent).toBe('Still loading…');

    // The page replaces its heading and focus falls to <body>; a follower still running would give it
    // to the page.
    await mutate(() => showPage('Your profile'));
    expect(document.body).toHaveFocus();
  });

  describe('for at most 10 s', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('follows the page until 10 s have passed, then stops', async () => {
      showPage('Loading…');
      focusRouteTarget();

      vi.advanceTimersByTime(9_999);
      await mutate(() => showPage('Still loading…'));
      expect(document.activeElement?.textContent).toBe('Still loading…');

      vi.advanceTimersByTime(1);
      await mutate(() => showPage('Your profile'));
      expect(document.body).toHaveFocus();
    });
  });
});
