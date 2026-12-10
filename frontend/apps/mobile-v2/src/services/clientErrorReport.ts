import {
  CLIENT_ERROR_FRAME_SEPARATOR,
  CLIENT_ERROR_MAX_FRAMES,
  CLIENT_ERROR_NAME_MAX_LENGTH,
  type AnalyticsErrorSource,
  type SpaTelemetryParams,
} from '@parkio/types';
import { currentAnalyticsScreenName, trackProductEvent } from './productAnalytics';

/**
 * Remote crash reporting (MAUTH-02) through the product analytics client: a `client_error` event
 * goes out only with granted analytics consent and the analytics vendor switched on, exactly like
 * every other product event. It never carries the error message, which can quote people, tokens
 * or server data: only the constructor name, a fingerprint, whether it was fatal, where it was
 * caught, the screen, and at most five frames reduced to `function file:line:column`.
 */
export type ClientErrorParams = Required<
  Pick<SpaTelemetryParams, 'errorName' | 'errorFingerprint' | 'errorFatal' | 'errorSource'>
> &
  Pick<SpaTelemetryParams, 'errorFrames' | 'screenName'>;

/** At most this many error events per app session (process), so a render loop cannot flood. */
export const CLIENT_ERROR_EVENTS_PER_SESSION = 5;

const FUNCTION_LIMIT = 60;
const FILE_LIMIT = 80;

let sentThisSession = 0;
const sentFingerprints = new Set<string>();

function errorName(error: unknown): string {
  const candidate =
    error instanceof Error
      ? error.constructor?.name || error.name
      : error === null
        ? 'null'
        : typeof error;
  const name = String(candidate).replace(/[^A-Za-z0-9_$]/g, '').slice(0, CLIENT_ERROR_NAME_MAX_LENGTH);
  return name || 'Error';
}

/** `file:line:column` with directories, query string and fragment removed, or `?`. */
function location(raw: string): string {
  const trimmed = raw.trim().replace(/^address at /, '');
  const position = /:(\d{1,7}):(\d{1,7})$/.exec(trimmed);
  if (!position) return '?';
  const path = trimmed.slice(0, position.index).replace(/[?#].*$/, '');
  const file = (path.split(/[\\/]/).pop() ?? '')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, FILE_LIMIT);
  return file ? `${file}:${position[1]}:${position[2]}` : '?';
}

function functionName(raw: string | undefined): string {
  const name = (raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_$.<>]/g, '')
    .slice(0, FUNCTION_LIMIT);
  return name || 'anonymous';
}

/**
 * The top frames of `stack`, reduced. Only lines in a stack frame format are read, so the message
 * line at the top of a V8/Hermes stack never becomes a frame.
 */
export function reduceStackFrames(stack: string | undefined): string[] {
  if (!stack) return [];
  const lines = stack.split('\n');
  const v8 = lines.some((line) => /^\s*at /.test(line));
  const frames: string[] = [];
  for (const line of lines) {
    if (frames.length >= CLIENT_ERROR_MAX_FRAMES) break;
    if (v8) {
      const match = /^\s*at (?:(.+?) \((.*)\)|(.*))$/.exec(line);
      if (!match) continue;
      const [, fn, inner, bare] = match;
      frames.push(`${functionName(fn)} ${location(inner ?? bare ?? '')}`);
    } else {
      // JavaScriptCore: `function@location`; a frame always ends in a position or native code.
      const match = /^([^@\s]*)@(.+:\d{1,7}:\d{1,7}|\[native code\])$/.exec(line.trim());
      if (!match) continue;
      frames.push(`${functionName(match[1])} ${location(match[2])}`);
    }
  }
  return frames;
}

/** FNV-1a, 32 bits, as 8 hex digits: groups repeats of one error, says nothing about it. */
function fingerprintOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function describeClientError(
  error: unknown,
  source: AnalyticsErrorSource,
  fatal: boolean,
): ClientErrorParams {
  const name = errorName(error);
  const frames = reduceStackFrames(error instanceof Error ? error.stack : undefined);
  const screenName = currentAnalyticsScreenName() ?? undefined;
  return {
    errorName: name,
    errorFingerprint: fingerprintOf([name, ...frames].join('\n')),
    errorFatal: fatal,
    errorSource: source,
    ...(frames.length > 0 ? { errorFrames: frames.join(CLIENT_ERROR_FRAME_SEPARATOR) } : {}),
    ...(screenName ? { screenName } : {}),
  };
}

/** Reports one error as a client_error event, within the caps. Never throws. */
export function reportClientError(error: unknown, source: AnalyticsErrorSource, fatal: boolean): void {
  try {
    if (sentThisSession >= CLIENT_ERROR_EVENTS_PER_SESSION) return;
    const params = describeClientError(error, source, fatal);
    if (sentFingerprints.has(params.errorFingerprint)) return;
    sentFingerprints.add(params.errorFingerprint);
    sentThisSession += 1;
    trackProductEvent('client_error', params);
  } catch {
    // Reporting an error must never raise another one.
  }
}

export function __resetClientErrorReportForTests(): void {
  sentThisSession = 0;
  sentFingerprints.clear();
}
