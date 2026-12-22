import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import type { LocationState } from '@/features/map/hooks';
import { useStartParkingSession } from '../useStartParkingSession';

jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
}));

jest.mock('@/services/api', () => ({
  parkingApi: {
    startParkingSession: jest.fn(),
    getActiveParkingSession: jest.fn(),
  },
}));

jest.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: jest.fn(() => true),
}));

function locationState(overrides: Partial<LocationState>): LocationState {
  return {
    status: 'denied',
    canAskAgain: false,
    getCanAskAgain: () => false,
    position: null,
    accuracy: null,
    getAccuracy: () => null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
    ...overrides,
  };
}

function renderStart(initial: LocationState) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(({ location }: { location: LocationState }) => useStartParkingSession(location), {
    wrapper,
    initialProps: { location: initial },
  });
}

describe('useStartParkingSession: a permission granted later in Settings', () => {
  it('leaves the "open Settings" state once the screen reads the permission as granted', async () => {
    const { result, rerender } = renderStart(locationState({}));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.phase).toBe('permissionDeniedSettings');

    // The map re-reads the permission when the app comes back from Settings.
    rerender({
      location: locationState({
        status: 'granted',
        canAskAgain: true,
        getCanAskAgain: () => true,
        position: { lat: 38.42, lng: 27.13 },
      }),
    });
    expect(result.current.phase).toBe('idle');
  });

  it('also leaves the "allow" state after a one-time denial', async () => {
    const { result, rerender } = renderStart(
      locationState({ status: 'unknown', canAskAgain: true, getCanAskAgain: () => true }),
    );
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.phase).toBe('permissionDeniedAsk');

    rerender({ location: locationState({ status: 'granted', canAskAgain: true, getCanAskAgain: () => true }) });
    expect(result.current.phase).toBe('idle');
  });

  it('keeps the denial while the permission is still refused', async () => {
    const { result, rerender } = renderStart(locationState({}));
    await act(async () => {
      await result.current.start();
    });
    rerender({ location: locationState({}) });
    expect(result.current.phase).toBe('permissionDeniedSettings');
  });
});
