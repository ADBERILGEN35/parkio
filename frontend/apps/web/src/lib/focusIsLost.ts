/** The focused control has left the page, and the user has not gone on to anything else. */
export function focusIsLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}
