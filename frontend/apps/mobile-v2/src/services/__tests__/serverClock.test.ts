import { AppState } from 'react-native';
import {
  addSleptTime,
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

  it('ignores the old Date of an answer from the HTTP cache', () => {
    recordServerDate(new Date(SERVER_NOW).toUTCString());
    jest.advanceTimersByTime(5 * MINUTE);
    recordServerDate(new Date(SERVER_NOW + MINUTE).toUTCString());
    expect(serverNowMs()).toBe(SERVER_NOW + 5 * MINUTE);

    // The header has whole seconds, so a fresh one can read a little behind: that one is taken.
    recordServerDate(new Date(SERVER_NOW + 5 * MINUTE - 1000).toUTCString());
    expect(serverNowMs()).toBe(SERVER_NOW + 5 * MINUTE - 1000);
  });

  it('takes a newer Date when the first one it saw was old', () => {
    recordServerDate(new Date(SERVER_NOW - 5 * MINUTE).toUTCString());
    recordServerDate(new Date(SERVER_NOW).toUTCString());
    expect(serverNowMs()).toBe(SERVER_NOW);
  });

  describe('when the app comes back after the phone slept (the monotonic timer stood still)', () => {
    const sleepFor = (ms: number) => jest.setSystemTime(Date.now() + ms);

    it('adds the time the phone slept', () => {
      recordServerDate(new Date(SERVER_NOW).toUTCString());
      jest.advanceTimersByTime(MINUTE);
      sleepFor(8 * MINUTE);
      addSleptTime();
      expect(serverNowMs()).toBe(SERVER_NOW + 9 * MINUTE);

      jest.advanceTimersByTime(MINUTE);
      sleepFor(2 * MINUTE);
      addSleptTime();
      expect(serverNowMs()).toBe(SERVER_NOW + 12 * MINUTE);
    });

    it('lets the next answer correct it when the phone clock was changed instead', () => {
      recordServerDate(new Date(SERVER_NOW).toUTCString());
      sleepFor(30 * MINUTE);
      addSleptTime();
      recordServerDate(new Date(SERVER_NOW + 2 * MINUTE).toUTCString());
      expect(serverNowMs()).toBe(SERVER_NOW + 2 * MINUTE);
    });

    it('does not go back when the phone clock was set back', () => {
      recordServerDate(new Date(SERVER_NOW).toUTCString());
      jest.advanceTimersByTime(MINUTE);
      sleepFor(-10 * MINUTE);
      addSleptTime();
      expect(serverNowMs()).toBe(SERVER_NOW + MINUTE);
    });
  });

  it('ignores a missing or unreadable Date header', () => {
    recordServerDate(undefined);
    recordServerDate('not a date');
    expect(serverNowMs()).toBeNull();
    expect(serverDeadline('later')).toBeNull();
  });

  it('reads the Date header of every answer of the client it is installed on', () => {
    let onFulfilled: ((response: { headers?: unknown }) => unknown) | undefined;
    const appState = jest.spyOn(AppState, 'addEventListener');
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

    // Installed with it: the sleeping time is added when the app comes back.
    expect(appState).toHaveBeenCalledTimes(1);
    const [event, onChange] = appState.mock.calls[0]!;
    expect(event).toBe('change');
    jest.setSystemTime(Date.now() + 3 * MINUTE);
    onChange('background');
    expect(serverNowMs()).toBe(SERVER_NOW + MINUTE);
    onChange('active');
    expect(serverNowMs()).toBe(SERVER_NOW + 4 * MINUTE);
    appState.mockRestore();
  });
});
