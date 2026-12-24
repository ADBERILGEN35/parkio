import { useCallback, useEffect, useRef, useState } from 'react';
import { RateLimitError, ValidationError } from '@parkio/api-client';
import type { LatLng } from '@parkio/geo';
import type { GeocodeSearchResponse } from '@parkio/types';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import {
  GEOCODING_RESULT_LIMIT,
  PlaceSearchBusyError,
  answeredSearch,
  geocodePlaces,
  type GeocodeResult,
} from './geocoding';
import { rankPlaceSuggestions } from './placeSuggestions';

/** The shortest query the backend accepts. Typeahead stays silent below it. */
export const AUTOCOMPLETE_MIN_CHARS = 3;

/** Debounce window for typeahead requests — keeps backend/provider usage polite. */
export const AUTOCOMPLETE_DEBOUNCE_MS = 350;

/**
 * Slightly calmer debounce for the anonymous public geocoding tier
 * (1/s replenish, burst 5). Still cancellation-first; does not globally change /map.
 */
export const PUBLIC_AUTOCOMPLETE_DEBOUNCE_MS = 400;

/** One fast retry smooths over transient gateway/network failures without hiding real outages. */
const AUTOCOMPLETE_RETRY_ATTEMPTS = 1;
const AUTOCOMPLETE_RETRY_DELAY_MS = 150;

/** A busy place provider usually answers again within a second or two; it is asked once more. */
const BUSY_RETRY_DELAY_MS = 1500;

/**
 * `busy`: the provider did not answer, so nothing is known about the query (not an empty result).
 * `tooShort`: a text below {@link AUTOCOMPLETE_MIN_CHARS} was submitted; it was not sent.
 */
export type AutocompleteStatus =
  | 'idle'
  | 'loading'
  | 'success'
  | 'error'
  | 'rateLimited'
  | 'busy'
  | 'tooShort';

/**
 * A geocoding lookup. `near` is {@link PlaceAutocompleteOptions.near} when the request starts, for
 * the server to prefer places around it (#811).
 */
export type PlaceSearchFn = (
  query: string,
  signal: AbortSignal,
  near?: LatLng | null,
) => Promise<GeocodeSearchResponse>;

export interface PlaceAutocompleteOptions {
  /**
   * Override the geocoding lookup. Defaults to authenticated
   * {@code GET /api/v1/geocoding/search}. Public Explore injects the certified
   * {@code GET /api/v1/public/geocoding/search} client.
   */
  searchFn?: PlaceSearchFn;
  /** Debounce override; omit to keep {@link AUTOCOMPLETE_DEBOUNCE_MS}. */
  debounceMs?: number;
  /**
   * When false, never retry failed lookups (preferred for anonymous public
   * rate-limited geocoding). Defaults to true for authenticated search.
   * A busy provider is asked once more either way, after {@link BUSY_RETRY_DELAY_MS}.
   */
  retry?: boolean;
  /**
   * The centre of the map the user is looking at (#811). Sent with each request so the server
   * prefers places around it, and suggestions near it are listed first. Omit where the search has
   * no map: the server then has no area preference and suggestions keep the provider's order.
   */
  near?: LatLng | null;
}

export interface PlaceAutocomplete {
  status: AutocompleteStatus;
  results: GeocodeResult[];
  /** The provider had no part in `results`: they are car parks, and the place itself was not searched. */
  carParksOnly: boolean;
  /** Debounced typeahead lookup; clears when below {@link AUTOCOMPLETE_MIN_CHARS}. */
  suggest: (query: string) => void;
  /**
   * Immediate (non-debounced) lookup for explicit submit; resolves with results. A query that is
   * already answered or on its way is not sent again, and one that is too short is not sent at all.
   * An answer of {@link carParksOnly} resolves with none, since one of those may not be what was meant,
   * and the same query asks again.
   */
  flush: (query: string) => Promise<GeocodeResult[]>;
  /** Clear results and cancel any pending/in-flight request (selection, Escape). */
  clear: () => void;
}

/**
 * Typeahead place search over Parkio's backend geocoding endpoint.
 *
 * Responsibilities:
 * - Debounce keystrokes and only fire at/above {@link AUTOCOMPLETE_MIN_CHARS}.
 * - Cancel pending debounce timers and in-flight requests when the query changes,
 *   a suggestion is selected, Escape closes the menu, or the component unmounts.
 * - Ignore stale responses so a slow earlier request never overwrites a newer one.
 * - Retry one transient failure by default; never retry 429 or a refused query; aborts are cancellation.
 * - Report a provider that did not answer as `busy`, and ask it once more after a short wait. Where
 *   car parks matched all the same, show them and say so.
 * - Send {@link PlaceAutocompleteOptions.near} with each request so the server prefers that area.
 * - Drop repeated suggestions and list the ones near {@link PlaceAutocompleteOptions.near} first,
 *   up to {@link GEOCODING_RESULT_LIMIT} (#811).
 */
export function usePlaceAutocomplete(options: PlaceAutocompleteOptions = {}): PlaceAutocomplete {
  const { geocodingApi } = useParkioSdk();
  const searchFn = options.searchFn;
  const debounceMs = options.debounceMs ?? AUTOCOMPLETE_DEBOUNCE_MS;
  const retryEnabled = options.retry !== false;
  const [status, setStatus] = useState<AutocompleteStatus>('idle');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [degraded, setDegraded] = useState(false);
  // Read when a request starts and when its response arrives, so a map that moves does not restart
  // the lookup.
  const nearRef = useRef(options.near);
  nearRef.current = options.near;

  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  // The request whose answer is shown or awaited, so asking the same thing again reuses it.
  const currentRef = useRef<{
    query: string;
    near: LatLng | null | undefined;
    answer: Promise<GeocodeResult[]>;
  } | null>(null);
  /** The answer `query` would only repeat: same text, same area to prefer. */
  const repeatedAnswer = useCallback((query: string) => {
    const current = currentRef.current;
    const near = nearRef.current;
    const sameArea = current?.near?.lat === near?.lat && current?.near?.lng === near?.lng;
    return current?.query === query && sameArea ? current.answer : null;
  }, []);

  const cancelPending = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = undefined;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    currentRef.current = null;
    // Invalidate any in-flight request in case a transport ignores abort.
    requestIdRef.current += 1;
  }, []);

  const clear = useCallback(() => {
    cancelPending();
    setStatus('idle');
    setResults([]);
  }, [cancelPending]);

  const runRequest = useCallback(
    (query: string): Promise<GeocodeResult[]> => {
      const requestId = (requestIdRef.current += 1);
      const controller = new AbortController();
      abortRef.current = controller;

      setStatus('loading');

      const lookup: PlaceSearchFn =
        searchFn ?? ((q, signal, near) => geocodePlaces(geocodingApi, q, signal, near));

      const showBusy = () => {
        if (requestId !== requestIdRef.current) return;
        setResults([]);
        setStatus('busy');
      };

      const near = nearRef.current;
      const answer = runGeocodeWithBusyRetry(
        lookup,
        query,
        near,
        controller.signal,
        retryEnabled,
        showBusy,
      )
        .then((response) => {
          if (requestId !== requestIdRef.current) return [];
          abortRef.current = null;
          const ranked = rankPlaceSuggestions(response.results, nearRef.current, GEOCODING_RESULT_LIMIT);
          setResults(ranked);
          setStatus('success');
          const partial = response.degraded === true;
          setDegraded(partial);
          if (!partial) return ranked;
          // Half an answer: the next submit asks again.
          currentRef.current = null;
          return [];
        })
        .catch((error: unknown) => {
          if (requestId !== requestIdRef.current) return [];
          abortRef.current = null;
          if (isAbortError(error)) return [];
          // A failed lookup is not an answer to reuse: the next submit asks again.
          currentRef.current = null;
          setResults([]);
          setStatus(
            error instanceof PlaceSearchBusyError ? 'busy' : isRateLimited(error) ? 'rateLimited' : 'error',
          );
          return [];
        });
      currentRef.current = { query, near, answer };
      return answer;
    },
    [geocodingApi, retryEnabled, searchFn],
  );

  const suggest = useCallback(
    (raw: string) => {
      const query = raw.trim();
      // Only white space changed: the answer on screen, or on its way, is still the one wanted.
      if (repeatedAnswer(query)) return;
      cancelPending();
      if (query.length < AUTOCOMPLETE_MIN_CHARS) {
        setStatus('idle');
        setResults([]);
        return;
      }
      // Show loading immediately so the dropdown reacts before the debounce fires.
      setStatus('loading');
      debounceRef.current = setTimeout(() => {
        void runRequest(query);
      }, debounceMs);
    },
    [cancelPending, debounceMs, repeatedAnswer, runRequest],
  );

  const flush = useCallback(
    (raw: string): Promise<GeocodeResult[]> => {
      const query = raw.trim();
      const repeated = repeatedAnswer(query);
      if (repeated) return repeated;
      cancelPending();
      if (query.length < AUTOCOMPLETE_MIN_CHARS) {
        setStatus(query ? 'tooShort' : 'idle');
        setResults([]);
        return Promise.resolve([]);
      }
      return runRequest(query);
    },
    [cancelPending, repeatedAnswer, runRequest],
  );

  useEffect(() => {
    return () => {
      cancelPending();
    };
  }, [cancelPending]);

  return { status, results, carParksOnly: degraded && status === 'success', suggest, flush, clear };
}

/**
 * A lookup the provider did not answer is repeated once after {@link BUSY_RETRY_DELAY_MS};
 * `onBusy` runs before the wait so the caller can say so meanwhile.
 */
async function runGeocodeWithBusyRetry(
  searchFn: PlaceSearchFn,
  query: string,
  near: LatLng | null | undefined,
  signal: AbortSignal,
  retryEnabled: boolean,
  onBusy: () => void,
): Promise<GeocodeSearchResponse> {
  try {
    return await runGeocodeWithOptionalRetry(searchFn, query, near, signal, retryEnabled);
  } catch (error) {
    if (!(error instanceof PlaceSearchBusyError)) throw error;
    onBusy();
    await abortableDelay(BUSY_RETRY_DELAY_MS, signal);
    return runGeocodeWithOptionalRetry(searchFn, query, near, signal, retryEnabled);
  }
}

async function runGeocodeWithOptionalRetry(
  searchFn: PlaceSearchFn,
  query: string,
  near: LatLng | null | undefined,
  signal: AbortSignal,
  retryEnabled: boolean,
): Promise<GeocodeSearchResponse> {
  const attempts = retryEnabled ? AUTOCOMPLETE_RETRY_ATTEMPTS : 0;
  let lastError: unknown;

  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    try {
      return answeredSearch(await searchFn(query, signal, near));
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw error;
      // Never retry rate limits — wait for the next user-driven search — nor a query the server
      // refused, which it would refuse again. A busy provider is retried by the caller, after a
      // longer wait.
      if (
        isRateLimited(error) ||
        error instanceof ValidationError ||
        error instanceof PlaceSearchBusyError
      ) {
        throw error;
      }
      lastError = error;
      if (attempt < attempts) {
        await abortableDelay(AUTOCOMPLETE_RETRY_DELAY_MS, signal);
      }
    }
  }

  throw lastError;
}

function isRateLimited(error: unknown): boolean {
  return error instanceof RateLimitError;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(createAbortError());

  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(createAbortError());
      },
      { once: true },
    );
  });
}

function createAbortError(): DOMException | Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'AbortError' ||
    error.name === 'CanceledError' ||
    ('code' in error && error.code === 'ERR_CANCELED')
  );
}
