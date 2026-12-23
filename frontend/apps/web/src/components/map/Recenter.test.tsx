import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Recenter } from './Recenter';

const map = vi.hoisted(() => {
  const state = { zoom: 12 };
  return { state, easeTo: vi.fn(), getZoom: () => state.zoom };
});

vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: map }),
}));

describe('Recenter', () => {
  beforeEach(() => {
    map.state.zoom = 12;
    map.easeTo.mockClear();
  });

  it('zooms in when the page asked for a closer view before the map was ready', () => {
    // The map was created at the city view (zoom 12); the location fix arrived before this mounted.
    render(<Recenter lat={38.4192} lng={27.1287} zoom={15} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [27.1287, 38.4192], zoom: 15 }),
    );
  });

  it('moves once when React runs the effect again with nothing new, as the app does in development', () => {
    // The app renders in StrictMode. A second move would read the zoom of the first one, which
    // has only just begun, and cancel the closer view.
    render(
      <StrictMode>
        <Recenter lat={38.4192} lng={27.1287} zoom={15} />
      </StrictMode>,
    );

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [27.1287, 38.4192], zoom: 15 }),
    );
  });

  it('keeps the zoom the user chose when only the centre moves', () => {
    const { rerender } = render(<Recenter lat={38.42} lng={27.13} zoom={15} />);
    map.state.zoom = 17;

    rerender(<Recenter lat={38.46} lng={27.1} zoom={15} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [27.1, 38.46], zoom: 17 }),
    );
  });

  it('returns to an unchanged centre on request, zooming in from a wider view', () => {
    const { rerender } = render(<Recenter lat={38.42} lng={27.13} zoom={15} requestKey={0} />);
    map.easeTo.mockClear();
    // The user panned away and zoomed out, then pressed locate: the fix is the same as before.
    map.state.zoom = 11;

    rerender(<Recenter lat={38.42} lng={27.13} zoom={15} requestKey={1} />);

    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [27.13, 38.42], zoom: 15 }),
    );

    // Already closer than the located zoom: the request keeps the user's zoom.
    map.state.zoom = 17;
    rerender(<Recenter lat={38.42} lng={27.13} zoom={15} requestKey={2} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 17 }));
  });

  it('does not zoom out for a wider view than a street that is not the city, as on /upload', () => {
    const { rerender } = render(<Recenter lat={38.42} lng={27.13} zoom={15} requestKey={1} />);
    map.state.zoom = 17;

    rerender(<Recenter lat={38.5} lng={27.2} zoom={13} requestKey={2} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: [27.2, 38.5], zoom: 17 }));
  });

  it('zooms out to the city for a position known only roughly, also at the same point again', () => {
    const { rerender } = render(<Recenter lat={38.42} lng={27.13} zoom={15} requestKey={1} />);
    map.state.zoom = 15;

    rerender(<Recenter lat={38.5} lng={27.2} zoom={12} requestKey={2} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: [27.2, 38.5], zoom: 12 }));

    map.state.zoom = 17;
    rerender(<Recenter lat={38.5} lng={27.2} zoom={12} requestKey={3} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: [27.2, 38.5], zoom: 12 }));
  });

  it('does not zoom out a user who zoomed in before the first locate or place pick', () => {
    // Location was refused, so the page still asks for the city view. The user zooms in to 18
    // and picks a place: the request brings the located zoom for the first time.
    const { rerender } = render(<Recenter lat={38.42} lng={27.13} zoom={12} requestKey={0} />);
    map.state.zoom = 18;

    rerender(<Recenter lat={38.46} lng={27.1} zoom={15} requestKey={1} />);

    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [27.1, 38.46], zoom: 18 }),
    );
  });
});
