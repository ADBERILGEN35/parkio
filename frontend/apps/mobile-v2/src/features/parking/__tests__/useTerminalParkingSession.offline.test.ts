import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { NetworkError } from '@parkio/api-client';
import { parkingKeys } from '@/data/keys';
import { useAuthStore } from '@/state/authStore';
import { useTerminalParkingSession } from '../useTerminalParkingSession';
import { parkingApi } from '@/services/api';

jest.mock('@/services/api', () => ({
  parkingApi: {
    completeParkingSession: jest.fn(),
    cancelParkingSession: jest.fn(),
    getActiveParkingSession: jest.fn(),
  },
}));

const SESSION_ID = 'd431ad5a-f8ce-4be2-b4dc-248b47990b39';
const completeSession = parkingApi.completeParkingSession as jest.Mock;
const cancelSession = parkingApi.cancelParkingSession as jest.Mock;
const getActive = parkingApi.getActiveParkingSession as jest.Mock;

function renderTerminal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(parkingKeys.activeSession(), { id: SESSION_ID, status: 'ACTIVE' });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useTerminalParkingSession(SESSION_ID), { wrapper });
}

describe('useTerminalParkingSession without a connection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@example.test', displayName: 'A', roles: ['USER'] } as never,
      sessionEpoch: 1,
    });
  });
  afterEach(() => act(() => onlineManager.setOnline(true)));

  it('sends nothing while offline and leaves a retry', async () => {
    act(() => onlineManager.setOnline(false));
    const { result } = renderTerminal();
    await act(async () => {
      await result.current.complete(SESSION_ID);
    });
    expect(completeSession).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('offline');
    expect(result.current.busy).toBe(false);
  });

  it('does not wait for the connection to check a request that was cut off', async () => {
    completeSession.mockImplementation(async () => {
      onlineManager.setOnline(false);
      throw new NetworkError();
    });
    getActive.mockRejectedValue(new NetworkError());
    const { result } = renderTerminal();
    await act(async () => {
      await result.current.complete(SESSION_ID);
    });
    expect(result.current.phase).toBe('ambiguousComplete');
    expect(result.current.busy).toBe(false);
  });
  it.each([
    ['complete', completeSession],
    ['cancel', cancelSession],
  ] as const)('%s keeps its key across an offline tap, so the server can replay the first answer', async (op, send) => {
    send.mockRejectedValueOnce(new NetworkError());
    getActive.mockResolvedValue({ id: SESSION_ID, status: 'ACTIVE' });
    const { result } = renderTerminal();
    await act(async () => {
      await result.current[op](SESSION_ID);
    });
    expect(result.current.phase).toBe(op === 'complete' ? 'ambiguousComplete' : 'ambiguousCancel');
    const firstKey = send.mock.calls[0][1];

    act(() => onlineManager.setOnline(false));
    await act(async () => {
      await result.current[op](SESSION_ID);
    });
    expect(result.current.phase).toBe('offline');

    act(() => onlineManager.setOnline(true));
    send.mockResolvedValueOnce({ id: SESSION_ID, status: op === 'complete' ? 'COMPLETED' : 'CANCELLED' });
    await act(async () => {
      await result.current[op](SESSION_ID);
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][1]).toBe(firstKey);
  });
});
