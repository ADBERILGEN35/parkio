import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { LazySpotMap } from './lazyMaps';
import { SpotMap } from './SpotMap';

interface MapProps {
  onError?: (event: unknown) => void;
  onStyleData?: () => void;
  children?: React.ReactNode;
}

const map = vi.hoisted(() => ({ props: null as MapProps | null }));

// jsdom has no WebGL: the library is replaced by a stub whose events the test raises.
vi.mock('./maplibreSetup', () => ({ assertMapSupported: () => undefined }));
vi.mock('react-map-gl/maplibre', () => ({
  default: (props: MapProps) => {
    map.props = props;
    return <div>{props.children}</div>;
  },
  Marker: ({ children }: { children?: React.ReactNode }) => <div data-testid="marker">{children}</div>,
}));

const styleFailure = { error: new Error('Failed to fetch the style') };
const tileFailure = { error: new Error('Failed to fetch a tile'), sourceId: 'openmaptiles', tile: {} };

describe('SpotMap', () => {
  afterEach(() => {
    map.props = null;
    vi.restoreAllMocks();
  });

  it('carries the name it is given', () => {
    renderWithProviders(<SpotMap latitude={41} longitude={29} ariaLabel="Map of Test Street 1" />);

    expect(screen.getByRole('region', { name: 'Map of Test Street 1' })).toBeInTheDocument();
  });

  it('gives way to the box that says it could not load when its style never arrives', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderWithProviders(<LazySpotMap latitude={41} longitude={29} />);
    await screen.findByTestId('marker');

    act(() => map.props?.onError?.(styleFailure));

    expect(await screen.findByText('The map could not load. The rest of the page still works.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('stays when a tile fails, or when something fails after the style is there', () => {
    renderWithProviders(<SpotMap latitude={41} longitude={29} />);

    act(() => map.props?.onError?.(tileFailure));
    act(() => map.props?.onStyleData?.());
    act(() => map.props?.onError?.(styleFailure));

    expect(screen.getByTestId('spot-map')).toBeInTheDocument();
  });

  it('leaves the failure to a page that handles it', () => {
    const onError = vi.fn();
    renderWithProviders(<SpotMap latitude={41} longitude={29} onError={onError} />);

    act(() => map.props?.onError?.(styleFailure));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('spot-map')).toBeInTheDocument();
  });
});
