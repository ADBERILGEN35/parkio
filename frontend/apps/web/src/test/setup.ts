import '@testing-library/jest-dom/vitest';
import { toHaveNoViolations } from 'jest-axe';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { stopFollowingRouteFocus } from '@/components/routeFocus';
import i18n, { initI18n } from '@/i18n';
import { loadStaffCatalogues } from '@/i18n/catalogueBackend';
import { server } from './server';

expect.extend(toHaveNoViolations);

/**
 * Node 24 undici rejects jsdom's AbortSignal in `new Request(..., { signal })`.
 * React Router's data router always passes a signal into createClientSideRequest.
 * Dropping the signal keeps navigation/tests working; production browsers are unaffected.
 * @see https://github.com/vitest-dev/vitest/issues/8374
 */
const OriginalRequest = globalThis.Request;
globalThis.Request = class Request extends OriginalRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    if (init?.signal) {
      const rest: RequestInit = { ...init };
      delete rest.signal;
      super(input, rest);
      return;
    }
    super(input, init);
  }
} as typeof OriginalRequest;

/**
 * jsdom has no Worker. A map asks first whether the browser can start the map's module worker
 * (components/map/maplibreSetup.ts); this stand-in answers as a browser that can: it reads the
 * worker's `type` option and starts nothing. A test of a browser that cannot stubs `Worker` itself.
 */
if (typeof globalThis.Worker === 'undefined') {
  globalThis.Worker = class TestWorker extends EventTarget {
    constructor(_url: string | URL, options?: WorkerOptions) {
      super();
      void options?.type;
    }
    postMessage() {}
    terminate() {}
  } as unknown as typeof Worker;
}

/**
 * jsdom has no WebGL either. A map also asks whether the browser gives it a WebGL 2 context
 * (maplibreSetup.ts); this stand-in answers as a browser that does, with a context without
 * extensions. Every other kind of context is jsdom's. A test of a browser without WebGL 2 stubs
 * `getContext` itself.
 */
const jsdomGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement, ...args: unknown[]) {
  if (args[0] === 'webgl2') return { getExtension: () => null } as unknown as WebGL2RenderingContext;
  return Reflect.apply(jsdomGetContext, this, args) as RenderingContext | null;
} as typeof HTMLCanvasElement.prototype.getContext;

/**
 * jsdom answers media queries from 31.1 on, for a window 1024 px wide: a desktop. The tests are
 * written for the phone layout, which `useMediaQuery` chooses without `matchMedia`; a test of the
 * desktop layout stubs it.
 */
Reflect.deleteProperty(globalThis, 'matchMedia');

/**
 * The tests load no style sheet, and part of it reaches the names of controls: a `span` that is
 * `sr-only` or stands in a flex row is a block, so a space goes before its text ("Show (Password)",
 * "Notifications 120"). Without this rule jsdom reads "Show(Password)".
 */
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>span.sr-only:not([hidden]), :is(.flex, .inline-flex) > span:not([hidden]) { display: block; }</style>',
);

/**
 * Vitest 4 reads the bytes of a file for `createObjectURL` from an internal field that jsdom no
 * longer has, so every call throws. The share form shows no preview then, and its tests would not notice.
 */
URL.createObjectURL = () => 'blob:http://localhost:3000/test-file';
URL.revokeObjectURL = () => undefined;

beforeAll(async () => {
  // Keep English strings in assertions (readable); app default remains Turkish.
  await initI18n('en');
  // Staff pages are rendered without their route here; their route loads these with the page.
  await loadStaffCatalogues();
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(async () => {
  // A page's focus follower must not move focus in the next test's DOM (#740).
  stopFollowingRouteFocus();
  server.resetHandlers();
  localStorage.clear();
  // PreferencesCard / setLocale can switch the shared singleton mid-suite.
  if (i18n.language !== 'en') {
    await i18n.changeLanguage('en');
  }
});

afterAll(() => server.close());
