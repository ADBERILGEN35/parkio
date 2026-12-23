import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { MapFloatingControls } from './MapFloatingControls';

describe('MapFloatingControls', () => {
  // While the rail shows, a phone has no other locate button (LK-34).
  it.each([
    [false, 'my_location'],
    [true, 'progress_activity'],
  ])('shows on the locate button whether the position is on its way: %s', (locating, icon) => {
    renderWithProviders(<MapFloatingControls onLocate={() => undefined} locating={locating} zoom={false} />);

    const locate = screen.getByRole('button', { name: 'Use my location' });
    expect(locate).toHaveTextContent(icon);
    expect(locate.hasAttribute('disabled')).toBe(locating);
  });
});
