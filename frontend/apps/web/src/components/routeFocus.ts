/**
 * How long focus follows a page that is still loading. A lazy route shows its Suspense fallback
 * until its chunk arrives, and React then replaces the fallback, so focus on it would fall to
 * `<body>` (#740).
 */
const FOLLOW_LOADING_PAGE_MS = 10_000;

let stopFollowing: (() => void) | null = null;

function findRouteTarget(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('[data-route-focus]') ??
    document.querySelector<HTMLElement>('h1') ??
    document.querySelector<HTMLElement>('main')
  );
}

function focusTarget(target: HTMLElement) {
  const hadTabIndex = target.hasAttribute('tabindex');
  const previousTabIndex = target.getAttribute('tabindex');
  if (!hadTabIndex) target.setAttribute('tabindex', '-1');
  target.classList.add('parkio-route-focus');
  target.focus({ preventScroll: true });
  if (!hadTabIndex) {
    target.addEventListener(
      'blur',
      () => {
        target.classList.remove('parkio-route-focus');
        if (previousTabIndex === null) target.removeAttribute('tabindex');
        else target.setAttribute('tabindex', previousTabIndex);
      },
      { once: true },
    );
  }
}

/** Stops following the page that {@link focusRouteTarget} focused last, if it still does. */
export function stopFollowingRouteFocus() {
  stopFollowing?.();
}

/**
 * Moves focus to the main content of the page now shown: its `[data-route-focus]` element, else its
 * first heading, else `<main>`. An element that takes focus only for this gets a temporary
 * `tabindex="-1"`, removed again on blur.
 *
 * Then focus follows the page while it loads (#740): whenever the DOM changes and focus has fallen
 * to `<body>`, for example because the Suspense fallback it was on gave way to the loaded page, the
 * page's target takes it. Focus on any other element is never taken: following stops once focus is
 * on an element other than the page's target, the user presses a pointer, another call takes over,
 * or after {@link FOLLOW_LOADING_PAGE_MS}.
 *
 * A key press alone does not stop it (#755). Tab, or any key that moves focus, ends following
 * through that focus check; Shift, another modifier or a shortcut that does not must not leave
 * focus on `<body>` when the chunk arrives.
 */
export function focusRouteTarget() {
  stopFollowingRouteFocus();

  let focused = findRouteTarget();
  if (focused) focusTarget(focused);

  if (typeof MutationObserver === 'undefined') return;

  const observer = new MutationObserver(() => {
    const active = document.activeElement;
    if (active && active !== document.body) {
      if (active !== focused) stop();
      return;
    }
    const target = findRouteTarget();
    if (target) {
      focused = target;
      focusTarget(target);
    }
  });
  const timer = window.setTimeout(() => stop(), FOLLOW_LOADING_PAGE_MS);
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    document.removeEventListener('pointerdown', stop, true);
    if (stopFollowing === stop) stopFollowing = null;
  };
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('pointerdown', stop, true);
  stopFollowing = stop;
}
