import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const HEIGHT = window.innerHeight;

/** The hook as a page loaded with this text size and this window height has it. */
async function peekIn(rootFontSize: number, height: number) {
  document.documentElement.style.fontSize = `${rootFontSize}px`;
  window.innerHeight = height;
  vi.resetModules();
  const { useCollapsedPeek } = await import('./collapsedPeek');
  return renderHook(() => useCollapsedPeek()).result;
}

describe('the height of the closed sheet', () => {
  afterEach(() => {
    document.documentElement.style.fontSize = '';
    window.innerHeight = HEIGHT;
  });

  it('is 88 px at the normal text size, however low the window', async () => {
    for (const height of [900, 640, 360, 200]) expect((await peekIn(16, height)).current).toBe(88);
  });

  it('grows with the text, and leaves a low window room for the cards', async () => {
    expect((await peekIn(32, 640)).current).toBe(176);
    expect((await peekIn(32, 360)).current).toBe(101);
    expect((await peekIn(32, 280)).current).toBe(88);
  });

  it('follows a phone that is turned', async () => {
    const peek = await peekIn(32, 640);
    act(() => {
      window.innerHeight = 360;
      window.dispatchEvent(new Event('resize'));
    });
    expect(peek.current).toBe(101);
  });
});
