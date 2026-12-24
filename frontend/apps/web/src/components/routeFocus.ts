/**
 * How long focus follows a page that is still loading. A lazy route shows its Suspense fallback
 * until its chunk arrives, and React then replaces the fallback, so focus on it would fall to
 * `<body>` (#740).
 */
const FOLLOW_LOADING_PAGE_MS = 10_000;

let stopFollowing: (() => void) | null = null;

/** Candidates in order of preference: a lower index is a better target. */
const ROUTE_TARGET_SELECTORS = ['[data-route-focus]', 'h1', 'main'] as const;

/**
 * Whether the element is rendered. While a lazy page loads, Suspense keeps the page being left in
 * the DOM with `display: none`, and a hidden element cannot take focus.
 */
function isRendered(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

function findRouteTarget(): { element: HTMLElement; rank: number } | null {
  for (const [rank, selector] of ROUTE_TARGET_SELECTORS.entries()) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (isRendered(element)) return { element, rank };
    }
  }
  return null;
}

/**
 * Whether nobody has used this page yet: a full page load (reload, typed URL, link from outside).
 * Chromium matches `:focus-visible` for script focus before any input, so the heading focused for
 * screen readers would carry a focus ring in front of every mouse user; it is focused quietly
 * instead. After a click or key press (an in-app navigation) the ring follows the browser's rule.
 */
function beforeFirstInput(): boolean {
  return typeof navigator !== 'undefined' && navigator.userActivation?.hasBeenActive === false;
}

/**
 * Whether the element that had the focus has gone, and the user has not put it anywhere else. A control that has
 * just become disabled counts: it is the active element for a moment longer, then a browser takes the focus away.
 */
export function isFocusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active.matches(':disabled');
}

/** Goes on from `target` when the focus was lost, and shows a keyboard user where that is. */
export function moveLostFocus(target: HTMLElement) {
  if (!isFocusLost()) return;
  focusTarget(target);
  if (target.matches(':focus-visible')) target.scrollIntoView?.({ block: 'nearest' });
}

/** Focus a heading or region that is not focusable itself, with the route focus style. */
export function focusTarget(target: HTMLElement) {
  const hadTabIndex = target.hasAttribute('tabindex');
  const previousTabIndex = target.getAttribute('tabindex');
  if (!hadTabIndex) target.setAttribute('tabindex', '-1');
  target.classList.add('parkio-route-focus');
  const quiet = beforeFirstInput();
  target.classList.toggle('parkio-route-focus-quiet', quiet);
  // The first key press shows the ring where the focus already is: a keyboard user who starts on
  // an element that keeps the focus (a scrollable <main>) sees it before a Tab moves on.
  const showRing = () => target.classList.remove('parkio-route-focus-quiet');
  if (quiet) document.addEventListener('keydown', showRing, { capture: true, once: true });
  target.focus({ preventScroll: true });
  target.addEventListener(
    'blur',
    () => {
      document.removeEventListener('keydown', showRing, { capture: true });
      target.classList.remove('parkio-route-focus', 'parkio-route-focus-quiet');
      if (hadTabIndex) return;
      if (previousTabIndex === null) target.removeAttribute('tabindex');
      else target.setAttribute('tabindex', previousTabIndex);
    },
    { once: true },
  );
}

/**
 * Moves focus to the main content of the page now shown, as {@link focusRouteTarget} does, without
 * following the page afterwards: for the skip link.
 */
export function focusPageContent() {
  const target = findRouteTarget();
  if (target) focusTarget(target.element);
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
 * Hidden elements are skipped: during in-app navigation to a page that is not loaded yet, Suspense
 * keeps the page being left in the DOM with `display: none`.
 *
 * Then focus follows the page while it loads (#740): whenever the DOM changes and focus has fallen
 * to `<body>`, or is still on the link that started the navigation because no target was rendered
 * yet, the page's target takes it; and focus this follower put on `<main>` moves on to the page's
 * heading once it renders. Focus on any other element is never taken: following stops once focus is
 * on an element other than the page's target, the user presses a pointer, another call takes over,
 * or after {@link FOLLOW_LOADING_PAGE_MS}.
 *
 * A key press alone does not stop it (#755). Tab, or any key that moves focus, ends following
 * through that focus check; Shift, another modifier or a shortcut that does not must not leave
 * focus on `<body>` when the chunk arrives.
 */
export function focusRouteTarget() {
  stopFollowingRouteFocus();

  // The link or button that started the navigation keeps focus until a target takes it.
  let origin: Element | null =
    document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  let focused: { element: HTMLElement; rank: number } | null = null;
  let taking = false;
  const take = (target: { element: HTMLElement; rank: number }) => {
    taking = true;
    focusTarget(target.element);
    taking = false;
    if (document.activeElement !== target.element) return;
    focused = target;
    origin = null;
  };

  const first = findRouteTarget();
  if (first) take(first);

  if (typeof MutationObserver === 'undefined') return;

  const observer = new MutationObserver(() => {
    const active = document.activeElement;
    const target = findRouteTarget();
    if (active && active !== document.body && active !== origin) {
      if (!focused || active !== focused.element) {
        stop();
        return;
      }
      // Focus is still where this follower put it: the main region gives way to the page's heading.
      if (target && target.rank < focused.rank) take(target);
      return;
    }
    if (target) take(target);
  });
  // Noticed at once, not only at the next change: a button may go away with the press on it, and the
  // focus it loses is then not the loading page's.
  const stopElsewhere = (event: FocusEvent) => {
    if (!taking && event.target !== origin && event.target !== focused?.element) stop();
  };
  const timer = window.setTimeout(() => stop(), FOLLOW_LOADING_PAGE_MS);
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    document.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('focusin', stopElsewhere);
    if (stopFollowing === stop) stopFollowing = null;
  };
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('pointerdown', stop, true);
  document.addEventListener('focusin', stopElsewhere);
  stopFollowing = stop;
}
