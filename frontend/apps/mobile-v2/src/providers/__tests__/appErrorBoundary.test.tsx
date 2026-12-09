import { Text } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Try } from 'expo-router/build/views/Try';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import {
  __resetAppErrorsForTests,
  clearAppErrors,
  installGlobalErrorHandlers,
  readRecentAppErrors,
  recordAppError,
} from '@/services/appErrors';
import { RootErrorBoundary } from '../AppErrorBoundary';
import { ErrorBoundary as MainErrorBoundary } from '../../../app/(main)/_layout';

const mockReplace = jest.fn();
const mockStore = new Map<string, unknown>();

jest.mock('expo-router', () => {
  const actual = jest.requireActual('expo-router/build/views/Try');
  return {
    Try: actual.Try,
    Redirect: () => null,
    Stack: Object.assign(() => null, { Screen: () => null }),
    usePathname: () => '/map',
    router: { replace: (...args: unknown[]) => mockReplace(...args) },
  };
});

// A device reports its window metrics at launch; jest has none.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  initialWindowMetrics: {
    frame: { x: 0, y: 0, width: 393, height: 852 },
    insets: { top: 47, left: 0, right: 0, bottom: 34 },
  },
}));

jest.mock('@/services/jsonStore', () => ({
  readJson: async (key: string) => mockStore.get(key) ?? null,
  writeJson: async (key: string, value: unknown) => {
    mockStore.set(key, JSON.parse(JSON.stringify(value)));
  },
  removeJson: async (key: string) => {
    mockStore.delete(key);
  },
}));

let shouldThrow = true;

function Flaky() {
  if (shouldThrow) {
    throw new Error('payload had an unexpected null');
  }
  return <Text>screen content</Text>;
}

/** expo-router wraps a route in `Try` with the route module's `ErrorBoundary` export. */
function Route({ boundary }: { boundary: typeof MainErrorBoundary }) {
  return (
    <Try catch={boundary}>
      <Flaky />
    </Try>
  );
}

describe('a screen that throws while rendering', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockStore.clear();
    mockReplace.mockClear();
    shouldThrow = true;
    __resetAppErrorsForTests();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows a localized recovery screen, records the error, and renders the screen again on retry', async () => {
    renderWithProviders(<Route boundary={MainErrorBoundary} />);

    expect(screen.getByText(tr['common.crash.title'])).toBeOnTheScreen();
    await waitFor(async () => expect(await readRecentAppErrors()).toHaveLength(1));
    expect((await readRecentAppErrors())[0]).toMatchObject({ source: 'render', fatal: false });

    shouldThrow = false;
    fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));

    expect(await screen.findByText('screen content')).toBeOnTheScreen();
  });

  it('offers a way back to the start', async () => {
    renderWithProviders(<Route boundary={MainErrorBoundary} />);
    shouldThrow = false;

    fireEvent.press(screen.getByRole('button', { name: tr['common.crash.home'] }));

    expect(mockReplace).toHaveBeenCalledWith('/');
    expect(await screen.findByText('screen content')).toBeOnTheScreen();
  });

  it('brings its own theme and locale at the root, where the app providers are gone', () => {
    render(<Route boundary={RootErrorBoundary} />);

    expect(screen.getByText(tr['common.crash.title'])).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: tr['common.crash.home'] })).toBeOnTheScreen();
  });
});

describe('uncaught errors and unhandled rejections', () => {
  type Handler = (error: unknown, isFatal?: boolean) => void;

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockStore.clear();
    __resetAppErrorsForTests();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function install() {
    const previous = jest.fn();
    let handler: Handler = () => undefined;
    let onUnhandled: (id: number, rejection: unknown) => void = () => undefined;
    installGlobalErrorHandlers({
      errorUtils: {
        getGlobalHandler: () => previous,
        setGlobalHandler: (next) => {
          handler = next;
        },
      },
      promiseRejectionTracker: (options) => {
        onUnhandled = options.onUnhandled;
      },
    });
    return { previous, handler: (e: unknown, fatal?: boolean) => handler(e, fatal), reject: (r: unknown) => onUnhandled(1, r) };
  }

  it('records an uncaught error and still runs the runtime handler', async () => {
    const { previous, handler } = install();
    const error = new TypeError('cannot read property of undefined');

    handler(error, false);

    expect(previous).toHaveBeenCalledWith(error, false);
    expect(await readRecentAppErrors()).toEqual([
      expect.objectContaining({ source: 'global', fatal: false, name: 'TypeError' }),
    ]);
  });

  it('records a fatal error before the runtime handler ends the process', async () => {
    const { previous, handler } = install();
    const error = new Error('fatal');

    handler(error, true);

    await waitFor(() => expect(previous).toHaveBeenCalledWith(error, true));
    expect(await readRecentAppErrors()).toEqual([
      expect.objectContaining({ source: 'global', fatal: true }),
    ]);
  });

  it('records an unhandled promise rejection', async () => {
    const { reject } = install();

    reject(new Error('request failed'));

    expect(await readRecentAppErrors()).toEqual([
      expect.objectContaining({ source: 'rejection', message: 'request failed' }),
    ]);
  });
});

describe('recorded error messages', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockStore.clear();
    __resetAppErrorsForTests();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keep no query string, e-mail address or token', async () => {
    // Built at run time from short pieces, so that no token-shaped string is kept in the repository.
    const jwtShaped = ['eyJ' + 'hdr'.repeat(4), 'eyJ' + 'body'.repeat(3), 'sig'.repeat(4)].join('.');
    const opaque = ['test', 'opaque', 'value'].join('-').repeat(3);
    const bearerValue = ['test', 'bearer', 'value'].join('-');
    await recordAppError(
      new Error(
        `GET https://api.parkio.test/spots?lat=38.41&key=abc failed for driver@parkio.test with Bearer ${bearerValue}; also ${jwtShaped} and ${opaque}`,
      ),
      'global',
    );

    const [record] = await readRecentAppErrors();
    expect(record.message).toContain('https://api.parkio.test/spots?[redacted]');
    expect(record.message).toContain('[email]');
    expect(record.message).toContain('Bearer [redacted]');
    expect(record.message).not.toMatch(/lat=|driver@|eyJ/);
    expect(record.message).not.toContain(bearerValue);
    expect(record.message).not.toContain(opaque);
    expect(record.message).toContain('[token]');
  });

  // A parse error can carry a whole HTML body: redaction must not stall the crash handler on it.
  it('are redacted quickly however long the message is', async () => {
    const huge = `parse failed: ${'w'.repeat(60_000)} ${'x.'.repeat(20_000)}`;
    const started = Date.now();

    await recordAppError(new Error(huge), 'global');

    expect(Date.now() - started).toBeLessThan(1_000);
    const [record] = await readRecentAppErrors();
    expect(record.message.length).toBeLessThanOrEqual(200);
  });

  // The long query string is replaced by a short marker, which pulls the tail of the read part
  // into the kept 200 characters: a token cut in half there must not survive as its first half.
  it('keep no part of a token that the read limit cuts in half', async () => {
    const token = ['opaque', 'value'].join('-').repeat(6);
    const head = `fetch failed /spots?${'q'.repeat(1_900)}`;
    const padding = ' '.repeat(2_000 - 24 - head.length);
    await recordAppError(new Error(`${head}${padding}${token} trailing words`), 'global');

    const [record] = await readRecentAppErrors();
    expect(record.message).toContain('?[redacted]');
    expect(record.message).not.toContain(token.slice(0, 12));
  });

  it('keep a marker when the read limit cuts a message with no white space', async () => {
    await recordAppError(new Error('w'.repeat(3_000)), 'global');

    const [record] = await readRecentAppErrors();
    expect(record.message).toBe('[cut]');
  });

  it('are forgotten when cleared at sign-out', async () => {
    await recordAppError(new Error('first'), 'global');

    await clearAppErrors();

    expect(await readRecentAppErrors()).toEqual([]);
  });
});
