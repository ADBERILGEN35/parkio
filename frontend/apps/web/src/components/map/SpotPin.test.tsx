import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { MapPicker } from './MapPicker';
import { SpotMap } from './SpotMap';

interface MarkerProps {
  children?: React.ReactNode;
  anchor?: string;
}

// jsdom has no WebGL: the library is replaced by plain elements.
vi.mock('./maplibreSetup', () => ({ assertMapSupported: () => undefined }));
vi.mock('react-map-gl/maplibre', () => ({
  default: ({ children }: MarkerProps) => <div>{children}</div>,
  Marker: ({ children, anchor }: MarkerProps) => (
    <div data-testid="marker" data-anchor={anchor}>
      {children}
    </div>
  ),
  useMap: () => ({ current: { easeTo: () => undefined, getZoom: () => 13 } }),
}));

describe('SpotPin', () => {
  it.each([
    ['the share form', () => <MapPicker latitude={41} longitude={29} onPick={() => undefined} />],
    ['the spot page', () => <SpotMap latitude={41} longitude={29} />],
  ])('marks the place in %s as the big map does: a named "P", centred on it (LK-31)', (_place, map) => {
    renderWithProviders(map());

    const marker = screen.getByTestId('marker');
    expect(within(marker).getByRole('img', { name: 'Map marker' })).toHaveTextContent('P');
    expect(marker).toHaveAttribute('data-anchor', 'center');
  });
});
