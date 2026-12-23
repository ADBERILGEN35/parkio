import { buildMapHtml } from '../mapHtml';

interface FakeElement {
  writes: number;
  arc: FakeElement | null;
  warn: { style: Record<string, string> } | null;
  [member: string]: unknown;
}

/** A DOM element stand-in that counts the writes a redraw would follow. */
function fakeElement(): FakeElement {
  const attrs = new Map<string, string>();
  const element: FakeElement = {
    writes: 0,
    className: '',
    style: {} as Record<string, string>,
    classList: { toggle: () => undefined },
    arc: null,
    warn: null,
    set innerHTML(html: string) {
      element.arc = fakeElement();
      const sign = /class="pk-warn"( style="display:none")?/.exec(html);
      element.warn = sign && { style: sign[1] ? { display: 'none' } : {} };
    },
    setAttribute(name: string, value: string) {
      element.writes += 1;
      attrs.set(name, String(value));
    },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    addEventListener: () => undefined,
    getContext: () => ({}),
    querySelector: (selector: string) =>
      selector === '.pk-arc'
        ? element.arc
        : selector === '.pk-warn'
          ? element.warn
          : selector === '.pk-pulse'
            ? { style: {} }
            : null,
  };
  return element;
}

/** Runs the map document's page script against stand-ins for MapLibre, the DOM and the timers. */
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
  const pageScript = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const setInterval = (callback: () => void) => {
    const id = nextTimer;
    nextTimer += 1;
    timers.set(id, callback);
    return id;
  };
  const clearInterval = (id: number) => timers.delete(id);

  const elements: FakeElement[] = [];
  const fakeMap = {
    on: () => undefined,
    touchZoomRotate: { disableRotation: () => undefined },
    getCenter: () => ({ lat: 38.5, lng: 27.2 }),
    getZoom: () => 14,
    getContainer: () => ({ clientHeight: 800 }),
  };
  const maplibregl = {
    Map: function FakeMap() {
      return fakeMap;
    },
    Marker: function FakeMarker() {
      const marker = {
        setLngLat: () => marker,
        addTo: () => marker,
        remove: () => undefined,
      };
      return marker;
    },
    LngLatBounds: function FakeBounds() {
      return {};
    },
  };
  const window: Record<string, unknown> = {
    maplibregl,
    ReactNativeWebView: { postMessage: () => undefined },
  };
  const document = {
    hidden: false,
    documentElement: { style: { setProperty: () => undefined } },
    createElement: () => {
      const element = fakeElement();
      elements.push(element);
      return element;
    },
  };
  const matchMedia = () => ({ matches: false });
  const run = new Function(
    'window',
    'document',
    'maplibregl',
    'setInterval',
    'clearInterval',
    'matchMedia',
    pageScript,
  );
  run(window, document, maplibregl, setInterval, clearInterval, matchMedia);

  const dispatch = (message: Record<string, unknown>) =>
    (window.__parkio_dispatch as (json: string) => void)(JSON.stringify(message));
  const tick = () => [...timers.values()].forEach((callback) => callback());
  const arcWrites = () => elements.reduce((sum, element) => sum + (element.arc?.writes ?? 0), 0);
  const warned = () => elements.some(({ warn }) => warn !== null && warn.style.display !== 'none');
  const hidden = () => elements.some((element) => (element.style as Record<string, string>).display === 'none');
  return { dispatch, tick, timers, arcWrites, warned, hidden, document };
}

const NOW = Date.parse('2026-12-10T10:00:00Z');

function spot(id: string, live: boolean, minutesLeft = 50) {
  return {
    id,
    lat: 38.42,
    lng: 27.14,
    live,
    createdAt: new Date(NOW - 10 * 60_000).toISOString(),
    expiresAt: live ? new Date(NOW + minutesLeft * 60_000).toISOString() : null,
  };
}

/**
 * The spot rings count down once a second. A map with nothing to count down, or whose rings would
 * not visibly change, must not wake up and redraw: on a phone that costs battery while the app
 * only sits open.
 */
describe('map countdown rings', () => {
  let now = NOW;

  beforeEach(() => {
    now = NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('hold no timer while no spot on the map is counting down', () => {
    const page = loadPage();
    page.dispatch({ op: 'setSpots', spots: [spot('a', false), spot('b', false)] });

    expect(page.timers.size).toBe(0);
  });

  it('write only when the ring moves by a visible step, not on every tick', () => {
    const page = loadPage();
    page.dispatch({ op: 'setSpots', spots: [spot('a', true), spot('b', false)] });
    expect(page.timers.size).toBe(1);
    const afterFirstDraw = page.arcWrites();

    for (let second = 1; second <= 5; second += 1) {
      now = NOW + second * 1000;
      page.tick();
    }

    // An hour-long countdown moves the ring by a fraction of a pixel in five seconds: at most one
    // half-pixel step, where every tick used to write the colour and the offset.
    expect(page.arcWrites() - afterFirstDraw).toBeLessThanOrEqual(1);
  });

  it('still move the ring as the spot ages', () => {
    const page = loadPage();
    page.dispatch({ op: 'setSpots', spots: [spot('a', true)] });
    const afterFirstDraw = page.arcWrites();

    now = NOW + 5 * 60_000;
    page.tick();

    expect(page.arcWrites()).toBeGreaterThan(afterFirstDraw);
  });

  // MM-14: the times are the server's, and the clock of a phone can be wrong.
  it('count on the time of the server when the phone is ahead of it', () => {
    const page = loadPage();
    now = NOW + 15 * 60_000;
    page.dispatch({ op: 'setSpots', spots: [spot('a', true, 10)], clockOffsetMs: -15 * 60_000 });
    expect(page.hidden()).toBe(false);
    now += 9 * 60_000;
    page.tick();
    expect(page.hidden()).toBe(false);
    now += 2 * 60_000;
    page.tick();
    expect(page.hidden()).toBe(true);
    expect(page.timers.size).toBe(0);
  });

  it('stop the timer once the last countdown has ended', () => {
    const page = loadPage();
    page.dispatch({ op: 'setSpots', spots: [spot('a', true, 1)] });
    expect(page.timers.size).toBe(1);

    now = NOW + 2 * 60_000;
    page.tick();

    expect(page.timers.size).toBe(0);
  });
});

/** MM-5: a pin that is already drawn follows the reports of the community. */
it('shows and hides the warning sign of a pin as its spot changes', () => {
  const page = loadPage();
  const send = (warning: boolean) =>
    page.dispatch({ op: 'setSpots', spots: [{ ...spot('a', false), warning }] });

  send(false);
  expect(page.warned()).toBe(false);
  send(true);
  expect(page.warned()).toBe(true);
  send(false);
  expect(page.warned()).toBe(false);
});
