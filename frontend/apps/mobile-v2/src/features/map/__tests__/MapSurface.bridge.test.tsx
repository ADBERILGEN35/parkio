import React, { createRef } from 'react';
import { act, render } from '@testing-library/react-native';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { MapSurface, type MapSurfaceHandle } from '../MapSurface';

// A document that has not booted by then is treated as failed, so the list fallback can take over.
const MAP_BOOT_TIMEOUT_MS = 10_000;

interface WebViewStubProps {
  source: { html: string };
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onRenderProcessGone?: () => void;
  onContentProcessDidTerminate?: () => void;
}

const mockInject = jest.fn();
let mockWebViewProps: WebViewStubProps | null = null;
let mockThemeMode: 'light' | 'dark' = 'light';

jest.mock('react-native-webview', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    WebView: ReactLocal.forwardRef((props: WebViewStubProps, ref: React.Ref<unknown>) => {
      mockWebViewProps = props;
      ReactLocal.useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));
      return <ReactNative.View testID="webview" />;
    }),
  };
});

jest.mock('@/theme/ThemeProvider', () => {
  const tokens = jest.requireActual('@/theme/tokens');
  return {
    useTheme: () => (mockThemeMode === 'dark' ? tokens.darkTheme : tokens.lightTheme),
  };
});

jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

const CENTER = { lat: 38.42, lng: 27.14 };

/** Id of the document currently loaded in the WebView. */
function currentDocument(): string {
  const match = /var DOCUMENT_ID = "([^"]+)"/.exec(mockWebViewProps?.source.html ?? '');
  return match?.[1] ?? '';
}

/** A message from the current document, or from the one given (an older, replaced document). */
function post(type: string, doc: string = currentDocument()) {
  act(() => {
    mockWebViewProps?.onMessage({ nativeEvent: { data: JSON.stringify({ type, doc }) } });
  });
}

function renderSurface(props: Partial<React.ComponentProps<typeof MapSurface>> = {}) {
  const ref = createRef<MapSurfaceHandle>();
  const view = render(
    <LocaleProvider>
      <MapSurface ref={ref} initialCenter={CENTER} initialZoom={13} {...props} />
    </LocaleProvider>,
  );
  const rerender = (next: Partial<React.ComponentProps<typeof MapSurface>> = props) =>
    view.rerender(
      <LocaleProvider>
        <MapSurface ref={ref} initialCenter={CENTER} initialZoom={13} {...next} />
      </LocaleProvider>,
    );
  return { ref, view, rerender };
}

function injectedOps(): string[] {
  return mockInject.mock.calls.map(([script]: [string]) => {
    const match = /"op\\?":\\?"(\w+)/.exec(script);
    return match?.[1] ?? script;
  });
}

describe('MapSurface bridge readiness', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockInject.mockClear();
    mockWebViewProps = null;
    mockThemeMode = 'light';
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends queued markers once the map document has booted, without waiting for every tile', () => {
    const onReady = jest.fn();
    const { ref } = renderSurface({ onReady });

    act(() => {
      ref.current?.setSpots([]);
      ref.current?.setUserLocation(CENTER);
    });
    expect(mockInject).not.toHaveBeenCalled();

    post('boot');

    expect(injectedOps()).toEqual(['setSpots', 'setUserLocation']);
    expect(onReady).toHaveBeenCalledTimes(1);

    // The later tile `load` does not report readiness a second time.
    post('ready');
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('reports a timeout when the map document never boots', () => {
    const onError = jest.fn();
    const { view } = renderSurface({ onError });

    act(() => {
      jest.advanceTimersByTime(MAP_BOOT_TIMEOUT_MS - 1);
    });
    expect(onError).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(onError).toHaveBeenCalledWith('timeout');
    expect(view.getByTestId('map-init-error')).toBeTruthy();
  });

  it('does not time out once the document has booted', () => {
    const onError = jest.fn();
    renderSurface({ onError });
    post('boot');

    act(() => {
      jest.advanceTimersByTime(MAP_BOOT_TIMEOUT_MS * 2);
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps the reported error instead of adding a timeout', () => {
    const onError = jest.fn();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderSurface({ onError });
    act(() => {
      mockWebViewProps?.onMessage({
        nativeEvent: { data: JSON.stringify({ type: 'error', code: 'webgl-unavailable' }) },
      });
    });

    act(() => {
      jest.advanceTimersByTime(MAP_BOOT_TIMEOUT_MS * 2);
    });
    expect(onError.mock.calls).toEqual([['webgl-unavailable']]);
  });

  it('queues commands sent while a new document loads after a theme change', () => {
    const onReady = jest.fn();
    const { ref, rerender } = renderSurface({ onReady });
    post('boot');
    mockInject.mockClear();

    mockThemeMode = 'dark';
    rerender({ onReady });
    act(() => {
      ref.current?.setUserLocation(CENTER);
    });
    expect(mockInject).not.toHaveBeenCalled();

    post('boot');
    expect(injectedOps()).toEqual(['setUserLocation']);
    expect(onReady).toHaveBeenCalledTimes(2);
  });

  it('ignores a late boot or ready from the document a theme change replaced', () => {
    const onReady = jest.fn();
    const { ref, rerender } = renderSurface({ onReady });
    const oldDocument = currentDocument();
    post('boot');

    mockThemeMode = 'dark';
    rerender({ onReady });
    expect(currentDocument()).not.toBe(oldDocument);
    mockInject.mockClear();
    act(() => {
      ref.current?.setSpots([]);
    });

    post('ready', oldDocument);
    post('boot', oldDocument);
    expect(mockInject).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledTimes(1);

    post('boot');
    expect(injectedOps()).toEqual(['setSpots']);
    expect(onReady).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the Android renderer is gone', 'onRenderProcessGone'],
    ['the iOS content process ended', 'onContentProcessDidTerminate'],
  ] as const)('starts a new map document when %s', (_reason, event) => {
    const onReady = jest.fn();
    const { ref } = renderSurface({ onReady });
    const firstDocument = currentDocument();
    post('boot');
    mockInject.mockClear();

    act(() => {
      mockWebViewProps?.[event]?.();
    });
    expect(currentDocument()).not.toBe(firstDocument);
    act(() => {
      ref.current?.setSpots([]);
    });
    expect(mockInject).not.toHaveBeenCalled();

    post('boot');
    expect(injectedOps()).toEqual(['setSpots']);
    expect(onReady).toHaveBeenCalledTimes(2);
  });

  it('reports the finished first load separately from the earlier readiness', () => {
    const onReady = jest.fn();
    const onLoad = jest.fn();
    renderSurface({ onReady, onLoad });

    post('boot');
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onLoad).not.toHaveBeenCalled();

    post('ready');
    post('ready');
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('builds the move stream into the page only when a caller listens to it', () => {
    renderSurface();
    expect(mockWebViewProps?.source.html.includes("post({ type: 'move'")).toBe(false);

    renderSurface({ onMove: jest.fn() });
    expect(mockWebViewProps?.source.html.includes("post({ type: 'move'")).toBe(true);
  });
});
