import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MAP_CENTER, DEFAULT_PICKER_ZOOM, LOCATED_ZOOM } from './mapConfig';
import { MapPicker, type MapPickerProps } from './MapPicker';

// MapLibre/WebGL cannot run in jsdom: the map is a plain element that keeps the view it started
// with, and `useMap` hands out a map that records where it was sent.
const map = vi.hoisted(() => ({
  easeTo: vi.fn(),
  getZoom: () => 13,
  getCenter: () => ({ lat: 38.42, lng: 387.14 }),
  initial: [] as { longitude: number; latitude: number; zoom: number }[],
  tap: null as unknown as (event: { lngLat: { lat: number; lng: number } }) => void,
}));

vi.mock('react-map-gl/maplibre', async () => {
  const { useState } = await import('react');
  return {
    __esModule: true,
    default: function MapStub({
      children,
      initialViewState,
      onClick,
    }: {
      children?: React.ReactNode;
      onClick: typeof map.tap;
      initialViewState: (typeof map.initial)[number];
    }) {
      useState(() => map.initial.push(initialViewState));
      map.tap = onClick;
      return <div>{children}</div>;
    },
    Marker: ({ longitude, latitude }: { longitude: number; latitude: number }) => (
      <span data-testid="marker">{`${latitude},${longitude}`}</span>
    ),
    useMap: () => ({ current: map }),
  };
});

vi.mock('./maplibreSetup', () => ({ assertMapSupported: () => {} }));

const noPin: MapPickerProps = { latitude: null, longitude: null, onPick: () => {} };
const lastMove = () => map.easeTo.mock.lastCall?.[0];

describe('MapPicker', () => {
  beforeEach(() => {
    map.easeTo.mockClear();
    map.initial.length = 0;
  });

  it('starts at the city view and moves nowhere while there is no pin and no place to show', () => {
    render(<MapPicker {...noPin} />);

    expect(map.initial).toEqual([
      { longitude: DEFAULT_MAP_CENTER.lng, latitude: DEFAULT_MAP_CENTER.lat, zoom: DEFAULT_PICKER_ZOOM },
    ]);
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it('gives the ordinary longitude of a point tapped on a repeated world (WM-18)', () => {
    const onPick = vi.fn();
    render(<MapPicker {...noPin} onPick={onPick} />);

    map.tap({ lngLat: { lat: 38.42, lng: 387.14 } });

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toBe(38.42);
    expect(onPick.mock.calls[0][1]).toBeCloseTo(27.14, 6);
  });

  // The arrow keys move the map, but only a tap or a click set the pin (AY-25).
  it('sets the pin where the map stands, without a pointer', async () => {
    const onPick = vi.fn();
    render(<MapPicker {...noPin} onPick={onPick} />);
    const user = userEvent.setup();

    await user.tab();
    expect(screen.getByRole('button', { name: 'Put the pin in the middle of the map' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toBe(38.42);
    expect(onPick.mock.calls[0][1]).toBeCloseTo(27.14, 6);
  });

  it('shows the place the page asks for close up, without a pin there', () => {
    const { rerender, queryByTestId } = render(<MapPicker {...noPin} />);

    rerender(<MapPicker {...noPin} view={{ lat: 38.4192, lng: 27.1287, requestKey: 1 }} />);

    expect(lastMove()).toMatchObject({ center: [27.1287, 38.4192], zoom: LOCATED_ZOOM });
    expect(queryByTestId('marker')).toBeNull();
  });

  it('shows the wider area of an approximate place', () => {
    const { rerender } = render(
      <MapPicker {...noPin} view={{ lat: 38.4192, lng: 27.1287, requestKey: 1, approximate: true }} />,
    );
    expect(map.initial[0]).toMatchObject({ longitude: 27.1287, latitude: 38.4192, zoom: DEFAULT_PICKER_ZOOM });

    rerender(<MapPicker {...noPin} view={{ lat: 38.5, lng: 27.2, requestKey: 2, approximate: true }} />);
    expect(lastMove()).toMatchObject({ center: [27.2, 38.5], zoom: DEFAULT_PICKER_ZOOM });
  });

  it('goes back to the same place when it is asked for again', () => {
    const view = { lat: 38.4192, lng: 27.1287, requestKey: 1 };
    const { rerender } = render(<MapPicker {...noPin} view={view} />);
    map.easeTo.mockClear();

    rerender(<MapPicker {...noPin} view={{ ...view, requestKey: 2 }} />);

    expect(lastMove()).toMatchObject({ center: [27.1287, 38.4192], zoom: LOCATED_ZOOM });
  });

  it('follows a pin set on the map at the zoom the user has', () => {
    const { rerender, getByTestId } = render(<MapPicker {...noPin} view={{ lat: 38.4, lng: 27.1, requestKey: 1 }} />);

    rerender(<MapPicker {...noPin} latitude={38.42} longitude={27.13} view={null} />);

    expect(lastMove()).toMatchObject({ center: [27.13, 38.42], zoom: 13 });
    expect(getByTestId('marker')).toHaveTextContent('38.42,27.13');
  });

  it('opens close to a pin that is set already, as when the user comes back to the step', () => {
    render(<MapPicker {...noPin} latitude={38.42} longitude={27.13} />);

    expect(map.initial).toEqual([{ longitude: 27.13, latitude: 38.42, zoom: LOCATED_ZOOM }]);
  });
});
