import { buildMapHtml } from '../mapHtml';

type Handler = (event?: unknown) => void;

/** Runs the page script of the map document against a recording stand-in for MapLibre. */
function loadPage() {
  const html = buildMapHtml({
    center: { lat: 38.42, lng: 27.14 },
    zoom: 12,
    mode: 'light',
    colors: {
      fresh: '#0050CB',
      aging: '#A06500',
      expiring: '#BA1A1A',
      track: '#DCE9FF',
      pillBg: '#FFFFFF',
      pillText: '#0B1C30',
      muted: '#727687',
      primary: '#0050CB',
      userDot: '#0050CB',
      userHalo: 'rgba(0,80,203,0.18)',
      municipal: '#006C49',
      municipalGlyph: '#FFFFFF',
      communityGlyph: '#FFFFFF',
    },
  });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const pageScript = scripts.at(-1) ?? '';

  const handlers: Record<string, Handler[]> = {};
  const calls: Array<{ op: string; options: Record<string, unknown> }> = [];
  const record = (op: string) => (options: Record<string, unknown>) => calls.push({ op, options });
  const fakeMap = {
    on: (name: string, handler: Handler) => {
      (handlers[name] ??= []).push(handler);
    },
    touchZoomRotate: { disableRotation: () => undefined },
    flyTo: record('flyTo'),
    jumpTo: record('jumpTo'),
    easeTo: record('easeTo'),
    fitBounds: (_bounds: unknown, options: Record<string, unknown>) => calls.push({ op: 'fitBounds', options }),
    getCenter: () => ({ lat: 38.5, lng: 27.2 }),
    getZoom: () => 14,
    getContainer: () => ({ clientHeight: 800 }),
  };
  const posted: Array<Record<string, unknown>> = [];
  const maplibregl = {
    Map: function FakeMap() {
      return fakeMap;
    },
    LngLatBounds: function FakeBounds() {
      return {};
    },
  };
  const window: Record<string, unknown> = {
    maplibregl,
    ReactNativeWebView: { postMessage: (json: string) => posted.push(JSON.parse(json)) },
  };
  const document = {
    documentElement: { style: { setProperty: () => undefined } },
    createElement: () => ({ getContext: () => ({}) }),
  };
  const run = new Function('window', 'document', 'maplibregl', 'setInterval', pageScript);
  run(window, document, maplibregl, () => 0);

  const dispatch = (message: Record<string, unknown>) =>
    (window.__parkio_dispatch as (json: string) => void)(JSON.stringify(message));
  const fire = (name: string, event: unknown = {}) => handlers[name]?.forEach((handler) => handler(event));
  const moveEnds = () => posted.filter((message) => message.type === 'moveEnd');
  return { dispatch, fire, calls, moveEnds };
}

describe('map document camera commands', () => {
  it('puts a centred target in the middle of the part the cards leave free', () => {
    const page = loadPage();
    page.dispatch({ op: 'flyTo', lat: 38.4, lng: 27.1, zoom: 15, padding: { top: 300, bottom: 0 } });
    page.dispatch({ op: 'jumpTo', lat: 38.4, lng: 27.1, zoom: 15, padding: { top: 300, bottom: 100 } });

    expect(page.calls[0]).toEqual({
      op: 'flyTo',
      options: expect.objectContaining({ center: [27.1, 38.4], zoom: 15, offset: [0, 150] }),
    });
    expect(page.calls[1]).toEqual({
      op: 'easeTo',
      options: expect.objectContaining({ center: [27.1, 38.4], offset: [0, 100], duration: 0 }),
    });
  });

  it('keeps the target on screen when the cards cover most of it', () => {
    const page = loadPage();
    page.dispatch({ op: 'flyTo', lat: 38.4, lng: 27.1, zoom: 15, padding: { top: 2000, bottom: 0 } });

    expect(page.calls[0].options.offset).toEqual([0, 320]);
  });

  it('reports no move for silent commands, also when one stops another', () => {
    const page = loadPage();
    page.dispatch({ op: 'flyTo', lat: 38.4, lng: 27.1, zoom: 15, silent: true });
    page.dispatch({ op: 'jumpTo', lat: 38.41, lng: 27.11, zoom: 15, silent: true });
    // The stopped fly and the jump each end with a moveend.
    page.fire('moveend', {});
    page.fire('moveend', {});

    expect(page.moveEnds()).toHaveLength(0);
  });

  it('always reports a move made by the user', () => {
    const page = loadPage();
    page.dispatch({ op: 'flyTo', lat: 38.4, lng: 27.1, zoom: 15, silent: true });
    page.fire('moveend', { originalEvent: {} });

    expect(page.moveEnds()).toEqual([expect.objectContaining({ byGesture: true })]);
    page.fire('moveend', {});
    expect(page.moveEnds()).toHaveLength(1);
  });
});
