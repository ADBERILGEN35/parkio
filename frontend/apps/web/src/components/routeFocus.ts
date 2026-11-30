/**
 * Moves focus to the main content of the page now shown: its `[data-route-focus]` element, else its
 * first heading, else `<main>`. An element that takes focus only for this gets a temporary
 * `tabindex="-1"`, removed again on blur.
 */
export function focusRouteTarget() {
  const target =
    document.querySelector<HTMLElement>('[data-route-focus]') ??
    document.querySelector<HTMLElement>('h1') ??
    document.querySelector<HTMLElement>('main');
  if (!target) return;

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
