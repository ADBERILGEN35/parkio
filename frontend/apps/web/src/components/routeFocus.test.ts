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

  // A keyboard user presses a button soon after the page has opened, and the press takes it away.
  it('stops as soon as focus moves to a control, before the page changes', async () => {
    const heading = showPage('Your notifications');
    const button = document.body.appendChild(document.createElement('button'));
    focusRouteTarget();
    expect(heading).toHaveFocus();

    button.focus();
    await mutate(() => button.remove());
    expect(document.body).toHaveFocus();
  });

  it('goes on through more than one loading state', async () => {
    showPage('Loading…');
    focusRouteTarget();
    await mutate(() => showPage('Still loading…'));
    let heading!: HTMLElement;
    await mutate(() => (heading = showPage('Your profile')));
    expect(heading).toHaveFocus();
  });

  // Back from another window, the browser reports the focus once more where it already was.
  it.each(['the heading it has focused', 'the link that started the navigation'])(
    'goes on when the window comes back with the focus on %s',
    async (where) => {
      const link = document.body.appendChild(document.createElement('a'));
      link.href = '/map';
      const start = where.startsWith('the heading') ? showPage('Loading…') : link;
      start.focus();
      focusRouteTarget();
      expect(start).toHaveFocus();

      fireEvent.focusIn(start);
      let heading!: HTMLElement;
      await mutate(() => (heading = showPage('Your profile')));
      expect(heading).toHaveFocus();
    },
  );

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

/**
 * In-app navigation to a page whose code is not loaded yet: the link keeps focus, Suspense hides the
 * page being left (`display: none`) and shows its fallback until the page arrives.
 */
describe('focusRouteTarget after in-app navigation to a page that loads late', () => {
  function clickedLink() {
    const nav = document.body.appendChild(document.createElement('nav'));
    const link = nav.appendChild(document.createElement('a'));
    link.href = '/notifications';
    link.textContent = 'Notifications';
    link.focus();
    return link;
  }

  /** The page being left, hidden the way Suspense hides it, and the app's main region around both. */
  function shell() {
    const main = document.body.appendChild(document.createElement('main'));
    const previous = main.appendChild(document.createElement('div'));
    previous.style.setProperty('display', 'none', 'important');
    previous.appendChild(document.createElement('h1')).textContent = 'My spots';
    const slot = main.appendChild(document.createElement('div'));
    return { main, slot };
  }

  function arrive(slot: HTMLElement, heading: string) {
    const h1 = document.createElement('h1');
    h1.textContent = heading;
    slot.replaceChildren(h1);
    return h1;
  }

  it('skips the hidden heading of the page left behind and focuses the loading page', async () => {
    clickedLink();
    const { slot } = shell();
    const loading = arrive(slot, 'Loading…');

    focusRouteTarget();
    expect(loading).toHaveFocus();

    const page = await (async () => {
      let h1!: HTMLElement;
      await mutate(() => {
        h1 = arrive(slot, 'Notifications');
      });
      return h1;
    })();
    expect(page).toHaveFocus();
  });

  it('moves focus from the link to the page heading once the page renders', async () => {
    const link = clickedLink();
    const { slot } = shell();
    slot.appendChild(document.createElement('p')).textContent = 'Loading…';
    // Only hidden headings: focus may go to the main region meanwhile, but must end on the page.
    focusRouteTarget();
    expect(link).not.toHaveFocus();

    let page!: HTMLElement;
    await mutate(() => {
      page = arrive(slot, 'Notifications');
    });
    expect(page).toHaveFocus();
  });

  it('keeps following while focus is still on the link that started the navigation', async () => {
    const link = clickedLink();
    const previous = document.body.appendChild(document.createElement('div'));
    previous.style.display = 'none';
    previous.appendChild(document.createElement('h1')).textContent = 'My spots';
    focusRouteTarget();
    expect(link).toHaveFocus();

    const slot = document.body.appendChild(document.createElement('div'));
    let page!: HTMLElement;
    await mutate(() => {
      page = arrive(slot, 'Notifications');
    });
    expect(page).toHaveFocus();
  });

  it('never takes focus from a control the user moved to while the page loads', async () => {
    const link = clickedLink();
    const { slot } = shell();
    slot.appendChild(document.createElement('p')).textContent = 'Loading…';
    const other = document.body.appendChild(document.createElement('button'));
    other.textContent = 'Search';
    focusRouteTarget();
    other.focus();

    await mutate(() => {
      arrive(slot, 'Notifications');
    });
    expect(other).toHaveFocus();
    expect(link).not.toHaveFocus();
  });
});

/** E2E-WE-38: a full page load focuses the heading for screen readers without painting a ring. */
describe('focus ring of the route target', () => {
  // jsdom has no user activation; browsers since 2023 do (Chromium 72, Firefox 120, Safari 16.4).
  const withActivation = (hasBeenActive: boolean) =>
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: { hasBeenActive, isActive: false },
    });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'userActivation');
  });

  it('focuses the heading quietly on a full page load, before any input', () => {
    withActivation(false);
    const heading = showPage('Spots');
    focusRouteTarget();
    expect(document.activeElement).toBe(heading);
    expect(heading).toHaveClass('parkio-route-focus', 'parkio-route-focus-quiet');
  });

  it('shows the ring at the first key press when the focus stays where the page load put it', () => {
    withActivation(false);
    const heading = showPage('Spots');
    focusRouteTarget();
    heading.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(heading);
    expect(heading).toHaveClass('parkio-route-focus');
    expect(heading).not.toHaveClass('parkio-route-focus-quiet');
  });

  it('keeps the ring after an in-app navigation that a click or key press started', () => {
    withActivation(true);
    const heading = showPage('Spots');
    focusRouteTarget();
    expect(document.activeElement).toBe(heading);
    expect(heading).toHaveClass('parkio-route-focus');
    expect(heading).not.toHaveClass('parkio-route-focus-quiet');
  });

  it('drops both classes when focus leaves the heading', () => {
    withActivation(false);
    const heading = showPage('Spots');
    focusRouteTarget();
    heading.blur();
    expect(heading).not.toHaveClass('parkio-route-focus');
    expect(heading).not.toHaveClass('parkio-route-focus-quiet');
  });
});
