import type { AnalyticsErrorSource } from '@parkio/types';
import { reportClientError } from './clientErrorReport';
import { readJson, removeJson, writeJson } from './jsonStore';

/**
 * App-wide error recording. Errors are kept on the device (the last {@link LOG_LIMIT}, without
 * stack or payload) and logged, and reported as a `client_error` product event without the
 * message (clientErrorReport.ts), which leaves the phone only with analytics consent and the
 * analytics vendor switched on.
 */
export type AppErrorSource = 'render' | 'global' | 'rejection';

export interface AppErrorRecord {
  at: string;
  source: AppErrorSource;
  fatal: boolean;
  name: string;
  message: string;
}

const REPORTED_SOURCE: Record<AppErrorSource, AnalyticsErrorSource> = {
  render: 'boundary',
  global: 'global_handler',
  rejection: 'unhandled_rejection',
};

const LOG_KEY = 'app-error-log';
const LOG_LIMIT = 20;
/** Messages can quote server data; keep only enough to recognise the error. */
const MESSAGE_LIMIT = 200;
/**
 * Redaction reads at most this much: an error can carry a whole response body, and the patterns
 * must not stall the crash handler on it. Generous enough that redaction still sees whole tokens
 * around the final cut.
 */
const REDACTION_INPUT_LIMIT = 2_000;

let writes: Promise<void> = Promise.resolve();

/**
 * Removes what an error message may carry about a person or a session before it is kept: query
 * strings, e-mail addresses, bearer tokens, JWTs and other long opaque tokens.
 */
export function redactErrorMessage(message: string): string {
  return message
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[\w-]*\.[\w-]*\.[\w-]*/g, '[token]')
    .replace(/[\w.%+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\?[^\s"'`]+/g, '?[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[token]');
}

/**
 * The part of a message that redaction reads. A cut inside a word drops that word: half a token is
 * too short for the patterns to recognise. A message that is one long word keeps a marker, so that
 * the record still shows that there was one.
 */
function readablePart(message: string): string {
  if (message.length <= REDACTION_INPUT_LIMIT) return message;
  const kept = message.slice(0, REDACTION_INPUT_LIMIT).replace(/\S+$/, '');
  return kept.trim() ? kept : '[cut]';
}

function describe(error: unknown): { name: string; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  return {
    name: error instanceof Error ? error.name || 'Error' : typeof error,
    message: redactErrorMessage(readablePart(raw)).slice(0, MESSAGE_LIMIT),
  };
}

function isRecord(value: unknown): value is AppErrorRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AppErrorRecord).at === 'string' &&
    typeof (value as AppErrorRecord).name === 'string'
  );
}

/** Records an error; the returned promise settles once it is stored. Never throws. */
export function recordAppError(
  error: unknown,
  source: AppErrorSource,
  fatal = false,
): Promise<void> {
  const record: AppErrorRecord = { at: new Date().toISOString(), source, fatal, ...describe(error) };
  console.warn(`[app] ${source} error`, record.name, record.message);
  reportClientError(error, REPORTED_SOURCE[source], fatal);
  writes = writes
    .then(async () => {
      const stored = await readJson<unknown>(LOG_KEY);
      const previous = Array.isArray(stored) ? stored.filter(isRecord) : [];
      await writeJson(LOG_KEY, [...previous, record].slice(-LOG_LIMIT));
    })
    .catch(() => undefined);
  return writes;
}

/** Forgets the recorded errors: at sign-out, so none is left for the next account. */
export function clearAppErrors(): Promise<void> {
  writes = writes.then(() => removeJson(LOG_KEY)).catch(() => undefined);
  return writes;
}

/** The recorded errors, oldest first. */
export async function readRecentAppErrors(): Promise<AppErrorRecord[]> {
  await writes;
  const stored = await readJson<unknown>(LOG_KEY);
  return Array.isArray(stored) ? stored.filter(isRecord) : [];
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

export interface GlobalErrorEnvironment {
  errorUtils?: {
    getGlobalHandler: () => GlobalHandler | undefined;
    setGlobalHandler: (handler: GlobalHandler) => void;
  };
  promiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, rejection: unknown) => void;
    onHandled: (id: number) => void;
  }) => void;
}

/** A fatal error ends the process in the previous handler: wait this long at most for the record. */
const FATAL_RECORD_WAIT_MS = 1_000;

function runtimeEnvironment(): GlobalErrorEnvironment {
  const runtime = globalThis as {
    ErrorUtils?: GlobalErrorEnvironment['errorUtils'];
    HermesInternal?: { enablePromiseRejectionTracker?: GlobalErrorEnvironment['promiseRejectionTracker'] };
  };
  return {
    errorUtils: runtime.ErrorUtils,
    // In development React Native's own tracker shows rejections in LogBox; keep it there.
    promiseRejectionTracker: __DEV__
      ? undefined
      : runtime.HermesInternal?.enablePromiseRejectionTracker?.bind(runtime.HermesInternal),
  };
}

let installed = false;

/**
 * Records uncaught JS errors and unhandled promise rejections. The previous global handler still
 * runs afterwards (in a release build it ends the process on a fatal error), so nothing that the
 * runtime did before is lost. Installs once.
 */
export function installGlobalErrorHandlers(
  environment: GlobalErrorEnvironment = runtimeEnvironment(),
): void {
  if (installed) return;
  installed = true;
  const { errorUtils, promiseRejectionTracker } = environment;
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error, isFatal) => {
      const recorded = recordAppError(error, 'global', Boolean(isFatal));
      if (!isFatal) {
        previous?.(error, isFatal);
        return;
      }
      const waited = new Promise<void>((settle) => setTimeout(settle, FATAL_RECORD_WAIT_MS));
      void Promise.race([recorded, waited]).then(() => previous?.(error, isFatal));
    });
  }
  promiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, rejection) => {
      void recordAppError(rejection, 'rejection');
    },
    onHandled: () => undefined,
  });
}

export function __resetAppErrorsForTests(): void {
  installed = false;
  writes = Promise.resolve();
}
