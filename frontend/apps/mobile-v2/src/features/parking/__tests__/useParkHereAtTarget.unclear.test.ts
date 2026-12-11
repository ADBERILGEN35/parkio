import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { ConflictError, NetworkError, TimeoutError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import { useAuthStore } from '@/state/authStore';
import * as api from '@/services/api';
import { useParkHereAtTarget } from '../useParkHereAtTarget';

jest.mock('@/services/api', () => ({
  parkingApi: {
    startParkingSession: jest.fn(),
    getActiveParkingSession: jest.fn(),
  },
  placesApi: { recordRecentParking: jest.fn() },
}));

jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));

jest.mock('@/services/spaTelemetry', () => ({
  trackParkHereFailed: jest.fn(),
  trackParkingSessionStarted: jest.fn(),
  trackRecentParkingRecordFailed: jest.fn(),
}));

jest.mock('@/services/rankingEvaluationCorrelation', () => ({
  recordOutcomeForSelectedCandidate: jest.fn(),
}));

const startMock = api.parkingApi.startParkingSession as jest.Mock;
const activeMock = api.parkingApi.getActiveParkingSession as jest.Mock;
const recentMock = api.placesApi.recordRecentParking as jest.Mock;

// Synthetic facility coordinates.
const FACILITY = { latitude: 38.4011, longitude: 27.1022 };
const TARGET = { kind: 'MUNICIPAL_FACILITY' as const, targetId: 'facility-1' };

function session(at: { latitude: number; longitude: number }) {
  return {
    id: 'session-1',
    status: 'ACTIVE' as const,
    parkingSource: 'MANUAL' as const,
    startedAt: '2026-12-01T09:00:00Z',
    endedAt: null,
    latitude: at.latitude,
    longitude: at.longitude,
    estimatedFee: null,
    lastConfirmedAt: '2026-12-01T09:00:00Z',
    completionType: null,
  };
}

function renderTarget() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, ...renderHook(() => useParkHereAtTarget(), { wrapper }) };
}

/** MSHARE-10: a lost answer was a plain error, and the next tap met the user's own new session as a conflict. */
describe('useParkHereAtTarget when the answer is lost', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    startMock.mockReset();
    activeMock.mockReset();
    recentMock.mockResolvedValue(undefined);
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'a@b.c', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });

  it('counts a session the server started at this place as started, and records the recent parking', async () => {
    startMock.mockRejectedValueOnce(new TimeoutError());
    activeMock.mockResolvedValue(session(FACILITY));
    const { result, client } = renderTarget();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.start({ ...FACILITY, target: TARGET, originSurface: 'municipal_preview' });
    });

    expect(outcome).toEqual({ status: 'success', session: session(FACILITY) });
    expect(result.current.phase).toBe('success');
    expect(client.getQueryData(parkingKeys.activeSession())).toEqual(session(FACILITY));
    expect(recentMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the key when nothing was started, so a second tap cannot start twice', async () => {
    startMock.mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValueOnce(session(FACILITY));
    activeMock.mockResolvedValue(null);
    const { result } = renderTarget();

    await act(async () => {
      await result.current.start({ ...FACILITY, target: TARGET });
    });
    expect(result.current.phase).toBe('error');
    await act(async () => {
      await result.current.start({ ...FACILITY, target: TARGET });
    });

    const [[, firstKey], [, secondKey]] = startMock.mock.calls;
    expect(secondKey).toBe(firstKey);
    expect(result.current.phase).toBe('success');
  });

  it('uses a new key for another place', async () => {
    startMock.mockRejectedValueOnce(new NetworkError('lost')).mockResolvedValueOnce(session({ latitude: 38.5, longitude: 27.2 }));
    activeMock.mockResolvedValue(null);
    const { result } = renderTarget();

    await act(async () => {
      await result.current.start({ ...FACILITY });
    });
    await act(async () => {
      await result.current.start({ latitude: 38.5, longitude: 27.2 });
    });

    const [[, firstKey], [, secondKey]] = startMock.mock.calls;
    expect(secondKey).not.toBe(firstKey);
  });

  it('reports a session elsewhere as the conflict it is', async () => {
    startMock.mockRejectedValueOnce(new TimeoutError());
    activeMock.mockResolvedValue(session({ latitude: 38.5, longitude: 27.2 }));
    const { result } = renderTarget();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.start({ ...FACILITY, target: TARGET });
    });

    expect(outcome).toEqual({ status: 'conflict' });
    expect(recentMock).not.toHaveBeenCalled();
  });
  // Review N3: the kept key lives in one component; another surface sends a new one and meets the
  // session it started as a conflict.
  describe('when the server says a session is already running', () => {
    const exists = () =>
      new ConflictError({
        code: 'ACTIVE_PARKING_SESSION_EXISTS',
        message: 'exists',
        traceId: 'trace-test',
        timestamp: '2026-12-01T09:00:00Z',
      });

    it('takes a running session at this place as the one the user started', async () => {
      startMock.mockRejectedValueOnce(exists());
      activeMock.mockResolvedValue(session(FACILITY));
      const { result } = renderTarget();

      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.start({ ...FACILITY, target: TARGET });
      });

      expect(outcome).toEqual({ status: 'success', session: session(FACILITY) });
      expect(result.current.phase).toBe('success');
      expect(recentMock).toHaveBeenCalledTimes(1);
    });

    it('still reports a running session elsewhere as a conflict', async () => {
      startMock.mockRejectedValueOnce(exists());
      activeMock.mockResolvedValue(session({ latitude: 38.5, longitude: 27.2 }));
      const { result } = renderTarget();

      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.start({ ...FACILITY, target: TARGET });
      });

      expect(outcome).toEqual({ status: 'conflict' });
      expect(recentMock).not.toHaveBeenCalled();
    });
  });
});
