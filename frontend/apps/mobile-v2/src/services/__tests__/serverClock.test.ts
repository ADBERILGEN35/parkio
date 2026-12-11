import {
  installServerClock,
  recordServerDate,
  resetServerClock,
  serverDeadline,
  serverNowMs,
} from '../serverClock';

jest.mock('@/services/api', () => ({}));

const SERVER_NOW = Date.parse('2026-07-21T09:02:00.000Z');
const MINUTE = 60_000;

/** Review N1: a window the server decides is counted on the server's time, not the phone's. */
describe('serverClock', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: SERVER_NOW + 10 * MINUTE });
    resetServerClock();
  });

  afterEach(() => {
    resetServerClock();
    jest.useRealTimers();
  });

  it('falls back to the phone clock before any answer carried the server time', () => {
    expect(serverNowMs()).toBeNull();
    expect(serverDeadline('2026-07-21T09:15:00.000Z')?.leftMs).toBe(3 * MINUTE);
  });

  it('keeps the server time on a monotonic timer when the phone clock is wrong or changed', () => {
    recordServerDate(new Date(SERVER_NOW).toUTCString());
    expect(serverNowMs()).toBe(SERVER_NOW);

    jest.setSystemTime(SERVER_NOW - 10 * MINUTE);
    jest.advanceTimersByTime(MINUTE);
    expect(serverNowMs()).toBe(SERVER_NOW + MINUTE);

    const deadline = serverDeadline('2026-07-21T09:05:00.000Z');
    expect(deadline?.leftMs).toBe(2 * MINUTE);
    // "until" on the phone's own clock: its now plus what is left.
    expect(deadline?.onPhoneClockMs).toBe(Date.now() + 2 * MINUTE);
  });

  it('ignores a missing or unreadable Date header', () => {
    recordServerDate(undefined);
    recordServerDate('not a date');
    expect(serverNowMs()).toBeNull();
    expect(serverDeadline('later')).toBeNull();
  });

  it('reads the Date header of every answer of the client it is installed on', () => {
    let onFulfilled: ((response: { headers?: unknown }) => unknown) | undefined;
    installServerClock({
      interceptors: {
        response: {
          use: (handler) => {
            onFulfilled = handler as typeof onFulfilled;
          },
        },
      },
    });
    const response = { headers: { get: (name: string) => (name === 'date' ? new Date(SERVER_NOW).toUTCString() : undefined) } };
    expect(onFulfilled?.(response)).toBe(response);
    expect(serverNowMs()).toBe(SERVER_NOW);

    onFulfilled?.({ headers: { date: new Date(SERVER_NOW + MINUTE).toUTCString() } });
    expect(serverNowMs()).toBe(SERVER_NOW + MINUTE);
  });
});
