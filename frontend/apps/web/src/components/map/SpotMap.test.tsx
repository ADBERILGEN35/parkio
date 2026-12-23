import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { MunicipalFacilityLocationSection } from '@/pages/MunicipalFacilityLocationSection';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { renderWithProviders } from '@/test/utils';
import { LazySpotMap } from './lazyMaps';
import { SpotMap } from './SpotMap';

interface MapProps {
  cooperativeGestures?: boolean;
  locale?: Record<string, string>;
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

  it('stays on the car park page when a tile fails, and offers a retry there when its style does (WM-15)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderWithProviders(
      <MunicipalFacilityLocationSection facility={makeMunicipalFacility()} facilityTitle="Konak Otopark" />,
    );
    await screen.findByTestId('marker');

    act(() => map.props?.onError?.(tileFailure));
    expect(screen.getByTestId('spot-map')).toBeInTheDocument();

    act(() => map.props?.onError?.(styleFailure));
    expect(screen.queryByTestId('spot-map')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('spot-map')).toBeInTheDocument();
  });

  it('leaves a swipe on the car park page to the page, and says how the map moves (LK-32)', async () => {
    const { unmount } = renderWithProviders(
      <MunicipalFacilityLocationSection facility={makeMunicipalFacility()} facilityTitle="Konak Otopark" />,
    );
    await screen.findByTestId('marker');
    expect(map.props?.cooperativeGestures).toBe(true);
    expect(map.props?.locale?.['CooperativeGesturesHandler.MobileHelpText']).toBe('Use two fingers to move the map');
    unmount();

    renderWithProviders(<SpotMap latitude={41} longitude={29} />);
    expect(map.props?.cooperativeGestures).toBeFalsy();
  });
});
