import { apiClient } from '@/services/api';

/**
 * Server time for windows the server decides, such as the claim undo window (review N1): the HTTP
 * `Date` header of the latest answer of the shared client, carried forward on a monotonic timer, so
 * a phone clock that is wrong, or is changed, does not open or close such a window. Until an answer
 * with a readable `Date` has arrived the phone clock stands in; the server decides the outcome either
 * way.
 */
let anchor: { serverMs: number; monotonicMs: number } | null = null;

function monotonicNow(): number {
  const perf = globalThis.performance;
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
}

/** Takes the server's time from an answer's `Date` header (second resolution). */
export function recordServerDate(header: unknown): void {
  if (typeof header !== 'string') return;
  const serverMs = Date.parse(header);
  if (!Number.isFinite(serverMs)) return;
  anchor = { serverMs, monotonicMs: monotonicNow() };
}

/** The server's time now, or null before any answer carried it. */
export function serverNowMs(): number | null {
  return anchor ? anchor.serverMs + (monotonicNow() - anchor.monotonicMs) : null;
}

/** Forget the server's time (tests, sign-out is not needed: the time is not the user's). */
export function resetServerClock(): void {
  anchor = null;
}

/**
 * What is left of a deadline the server set, counted on the server's time, and when that is on the
 * phone's own clock (for "until HH:MM"). Null for an unreadable instant.
 */
export function serverDeadline(untilIso: string): { leftMs: number; onPhoneClockMs: number } | null {
  const until = Date.parse(untilIso);
  if (!Number.isFinite(until)) return null;
  const phoneNow = Date.now();
  const leftMs = until - (serverNowMs() ?? phoneNow);
  return { leftMs, onPhoneClockMs: phoneNow + leftMs };
}

interface ResponseLike {
  headers?: unknown;
}

function dateHeader(response: ResponseLike): unknown {
  const headers = response.headers as
    | ({ get?: (name: string) => unknown } & Record<string, unknown>)
    | undefined;
  if (!headers) return undefined;
  return typeof headers.get === 'function' ? headers.get('date') : headers['date'];
}

interface ClientLike {
  interceptors?: {
    response?: { use: (onFulfilled: <T extends ResponseLike>(response: T) => T) => unknown };
  };
}

let installed = false;

/** Reads the `Date` of every answer of the shared client; once. */
export function installServerClock(client: ClientLike | undefined = apiClient as unknown as ClientLike): void {
  if (installed || !client?.interceptors?.response) return;
  installed = true;
  client.interceptors.response.use((response) => {
    recordServerDate(dateHeader(response));
    return response;
  });
}

installServerClock();
