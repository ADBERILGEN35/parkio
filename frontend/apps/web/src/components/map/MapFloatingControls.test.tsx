import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { MapFloatingControls } from './MapFloatingControls';

describe('MapFloatingControls', () => {
  // While the rail shows, a phone has no other locate button (LK-34).
  it.each([
    [false, 'my_location'],
    [true, 'progress_activity'],
  ])('shows on the locate button whether the position is on its way: %s', async (locating, icon) => {
    const onLocate = vi.fn();
    renderWithProviders(<MapFloatingControls onLocate={onLocate} locating={locating} zoom={false} />);

    const locate = screen.getByRole('button', { name: 'Use my location' });
    expect(locate).toHaveTextContent(icon);
    expect(locate.getAttribute('aria-busy')).toBe(locating ? 'true' : null);
    expect(locate.getAttribute('aria-disabled')).toBe(locating ? 'true' : null);

    // Not `disabled`, which would drop the keyboard to the page: the button keeps it and asks only once.
    locate.focus();
    await userEvent.keyboard('{Enter}');
    expect(locate).toHaveFocus();
    expect(onLocate).toHaveBeenCalledTimes(locating ? 0 : 1);
  });
});
