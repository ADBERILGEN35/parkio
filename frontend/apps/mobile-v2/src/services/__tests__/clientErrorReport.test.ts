/**
 * MAUTH-02: uncaught errors reach the product analytics client as a client_error event, without
 * the message, only with consent, and capped.
 */

import { assertSpaTelemetryParams } from '@parkio/validation';
import type { CapturedAnalyticsEvent } from '@parkio/product-analytics';
import {
  __resetAppErrorsForTests,
  clearAppErrors,
  installGlobalErrorHandlers,
  readRecentAppErrors,
  recordAppError,
} from '../appErrors';
import {
  CLIENT_ERROR_EVENTS_PER_SESSION,
  __resetClientErrorReportForTests,
  reduceStackFrames,
} from '../clientErrorReport';
import {
  initProductAnalytics,
  resetProductAnalyticsForTests,
  setProductAnalyticsConsent,
  trackScreenViewed,
  useLocalProductAnalyticsCapture,
} from '../productAnalytics';

const SECRET_MESSAGE =
  'Sign-in failed for ada.lovelace@example.test with Bearer abc.def.ghi and token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln at /data/user/0/dev.parkio/files?session=123';

/** A Hermes-style stack whose first line repeats the message. */
function hermesError(fn = 'renderSpotCard', line = 12): TypeError {
  const error = new TypeError(SECRET_MESSAGE);
  error.stack = [
    `TypeError: ${SECRET_MESSAGE}`,
    `    at ${fn} (address at /data/app/~~x==/dev.parkio.mobilev2/base.apk/assets/index.android.bundle?platform=android#frag:${line}:345)`,
    '    at anonymous (http://10.0.2.2:8081/index.bundle?platform=android&dev=true&token=abc:1:2048)',
    '    at apply (native)',
    '    at C:\\Users\\someone\\parkio\\src\\screens\\Map.tsx:40:7',
    '    at commitRoot (index.android.bundle:9:10)',
    '    at sixth (index.android.bundle:11:12)',
  ].join('\n');
  return error;
}

let capture: { events: CapturedAnalyticsEvent[] };

const errorEvents = () => capture.events.filter((event) => event.name === 'client_error');

beforeEach(async () => {
  resetProductAnalyticsForTests();
  __resetClientErrorReportForTests();
  __resetAppErrorsForTests();
  await clearAppErrors();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  await initProductAnalytics();
  capture = useLocalProductAnalyticsCapture();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('client_error events', () => {
  it('leave nothing without analytics consent', async () => {
    await recordAppError(hermesError(), 'render');
    await setProductAnalyticsConsent('denied');
    await recordAppError(hermesError('other'), 'render');

    expect(errorEvents()).toHaveLength(0);
  });

  it('carry the name, frames and screen, never the message, an address or a token', async () => {
    await setProductAnalyticsConsent('granted');
    trackScreenViewed('/map');

    await recordAppError(hermesError(), 'render');

    expect(errorEvents()).toHaveLength(1);
    const params = errorEvents()[0].params ?? {};
    expect(params).toMatchObject({
      errorName: 'TypeError',
      errorFatal: false,
      errorSource: 'boundary',
      screenName: 'map',
      errorFrames:
        'renderSpotCard index.android.bundle:12:345 | anonymous index.bundle:1:2048 | apply ? | anonymous Map.tsx:40:7 | commitRoot index.android.bundle:9:10',
    });
    expect(params.errorFingerprint).toMatch(/^[0-9a-f]{8}$/);
    const payload = JSON.stringify(errorEvents()[0]);
    for (const leak of ['@', 'example.test', 'lovelace', 'Bearer', 'eyJ', 'Sign-in', '/data/', 'Users', 'session=', 'platform=', 'token']) {
      expect(payload).not.toContain(leak);
    }
    // The shared validator accepts what goes out.
    expect(() => assertSpaTelemetryParams(params)).not.toThrow();
  });

  it('are sent once per fingerprint and at most five times per app session', async () => {
    await setProductAnalyticsConsent('granted');

    for (let i = 0; i < 3; i += 1) await recordAppError(hermesError('loop'), 'render');
    expect(errorEvents()).toHaveLength(1);

    for (let i = 0; i < 10; i += 1) await recordAppError(hermesError(`fn${i}`, i + 1), 'global');
    expect(errorEvents()).toHaveLength(CLIENT_ERROR_EVENTS_PER_SESSION);
  });

  it('come from the global handler and unhandled rejections too, and errors stay on the device', async () => {
    await setProductAnalyticsConsent('granted');
    let handler: (error: unknown, isFatal?: boolean) => void = () => undefined;
    let onUnhandled: (id: number, rejection: unknown) => void = () => undefined;
    installGlobalErrorHandlers({
      errorUtils: {
        getGlobalHandler: () => undefined,
        setGlobalHandler: (next) => {
          handler = next;
        },
      },
      promiseRejectionTracker: (options) => {
        onUnhandled = options.onUnhandled;
      },
    });

    handler(hermesError('fromHandler'), false);
    onUnhandled(1, hermesError('fromPromise'));

    expect(errorEvents().map((event) => event.params?.errorSource)).toEqual([
      'global_handler',
      'unhandled_rejection',
    ]);
    expect((await readRecentAppErrors()).map((record) => record.source)).toEqual(['global', 'rejection']);
  });

  it('take Hermes frames only after the message, even when a message line starts with "at "', async () => {
    await setProductAnalyticsConsent('granted');
    const message =
      'Could not save\nat ada.lovelace@example.test\n    at leak (ada.lovelace@example.test:1:2)';
    const error = new TypeError(message);
    error.stack = [
      `TypeError: ${message}`,
      '    at saveProfile (address at index.android.bundle:7:8)',
      '    at anonymous (index.android.bundle:9:10)',
    ].join('\n');
    const expected = ['saveProfile index.android.bundle:7:8', 'anonymous index.android.bundle:9:10'];

    expect(reduceStackFrames(error.stack, message)).toEqual(expected);
    // Without the message to cut at, the frame shape alone still refuses both message lines.
    expect(reduceStackFrames(error.stack)).toEqual(expected);
    await recordAppError(error, 'render');
    expect(errorEvents()[0].params?.errorFrames).toBe(expected.join(' | '));
    const payload = JSON.stringify(errorEvents()[0]);
    for (const leak of ['@', 'example', 'lovelace', 'leak']) expect(payload).not.toContain(leak);
  });

  it('take V8 frames only after the message, even when a message line starts with "at "', () => {
    const message =
      'bad input\n    at ada.lovelace@example.test\n    at Object.leak (http://a/ada@example.test:1:2)';
    const stack = [
      `Error: ${message}`,
      '    at Object.<anonymous> (/srv/app/dist/main.js:3:4)',
      '    at new Widget (http://localhost:8081/index.bundle?x=1:5:6)',
      '    at Foo.bar [as baz] (C:\\app\\src\\foo.ts:7:8)',
      '    at main.js:9:10',
    ].join('\n');
    const expected = [
      'Object.<anonymous> main.js:3:4',
      'newWidget index.bundle:5:6',
      'Foo.barasbaz foo.ts:7:8',
      'anonymous main.js:9:10',
    ];

    expect(reduceStackFrames(stack, message)).toEqual(expected);
    expect(reduceStackFrames(stack)).toEqual(expected);
  });

  it('reduce JavaScriptCore stacks and ignore a message line that looks like one', () => {
    expect(
      reduceStackFrames(
        [
          'ada@example.test failed',
          'render@http://10.0.2.2:8081/index.bundle?platform=ios:5:6',
          '@[native code]',
        ].join('\n'),
      ),
    ).toEqual(['render index.bundle:5:6', 'anonymous ?']);
  });
});
