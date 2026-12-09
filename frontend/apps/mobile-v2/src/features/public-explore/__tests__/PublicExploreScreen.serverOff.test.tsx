import { screen } from '@testing-library/react-native';
import { NetworkError, NotFoundError, ServerError, UnauthorizedError } from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';
import { isPublicExploreOffError } from '../publicExploreAvailability';

const mockUseQuery = jest.fn();

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  return { ...actual, useQuery: (...args: unknown[]) => mockUseQuery(...args) };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'unknown',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    accuracy: null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  }),
}));

jest.mock('@/features/map/MapSurface', () => {
  const { forwardRef } = require('react');
  const { View } = require('react-native');
  return {
    MapSurface: forwardRef(function MapSurfaceStub() {
      return <View testID="map-surface" />;
    }),
  };
});

jest.mock('@/features/public-explore/PublicMapSearchOverlay', () => ({
  PublicMapSearchOverlay: () => null,
}));

// Both open only on a selection or a gated action; stubbed to keep the bottom sheet out.
jest.mock('@/features/map/MunicipalFacilitySheet', () => ({ MunicipalFacilitySheet: () => null }));
jest.mock('@/features/auth/AuthGate', () => ({ AuthGate: () => null }));

import { PublicExploreScreen } from '../PublicExploreScreen';

function errorBody(code: string) {
  return { code, message: code, traceId: 'trace-explore', timestamp: '2026-11-30T10:00:00Z' };
}

function failedQuery(error: unknown) {
  return { data: undefined, error, isError: true, isFetching: false, refetch: jest.fn() };
}

const UNAVAILABLE = 'Herkese açık keşif şu anda kullanılamıyor.';

/** #679: with the server flag off, anonymous Explore says so instead of an error whose retry cannot succeed. */
describe('PublicExploreScreen when the server does not offer Explore', () => {
  it.each([
    ['the gateway refuses the anonymous request (401)', new UnauthorizedError(errorBody('MISSING_TOKEN'))],
    ['parking-service has no Explore endpoint (404)', new NotFoundError(errorBody('NOT_FOUND'))],
  ])('says Explore is unavailable when %s', (_reason, error) => {
    mockUseQuery.mockReturnValue(failedQuery(error));
    renderWithProviders(<PublicExploreScreen />);

    expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
    expect(screen.getByText('Giriş yapın')).toBeTruthy();
    expect(screen.queryByTestId('map-surface')).toBeNull();
  });

  it('keeps saying so when the origin changes later, and sends no new request', () => {
    mockUseQuery.mockReturnValue(failedQuery(new UnauthorizedError(errorBody('MISSING_TOKEN'))));
    const view = renderWithProviders(<PublicExploreScreen />);
    expect(screen.getByText(UNAVAILABLE)).toBeTruthy();

    // A late GPS fix gives the query a new key: no data and no error until it answers.
    mockUseQuery.mockReturnValue({ data: undefined, error: null, isError: false, isFetching: false, refetch: jest.fn() });
    view.rerender(<PublicExploreScreen />);

    expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByTestId('map-surface')).toBeNull();
    const lastOptions = mockUseQuery.mock.calls.at(-1)?.[0] as { enabled?: boolean };
    expect(lastOptions.enabled).toBe(false);
  });

  it('keeps the map and its retry for other failures', () => {
    mockUseQuery.mockReturnValue(failedQuery(new ServerError(503, errorBody('UNAVAILABLE'))));
    renderWithProviders(<PublicExploreScreen />);

    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
    expect(screen.getByTestId('map-surface')).toBeTruthy();
  });
});

describe('isPublicExploreOffError', () => {
  it('is true only for the answers a disabled Explore gives', () => {
    expect(isPublicExploreOffError(new UnauthorizedError(errorBody('MISSING_TOKEN')))).toBe(true);
    expect(isPublicExploreOffError(new NotFoundError(errorBody('NOT_FOUND')))).toBe(true);
    expect(isPublicExploreOffError(new ServerError(503, errorBody('UNAVAILABLE')))).toBe(false);
    expect(isPublicExploreOffError(new NetworkError())).toBe(false);
    expect(isPublicExploreOffError(null)).toBe(false);
  });
});
