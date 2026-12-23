/** How many px a rem is: 16 at the browser's normal text size, more when the reader has larger text. */
export function remInPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}
