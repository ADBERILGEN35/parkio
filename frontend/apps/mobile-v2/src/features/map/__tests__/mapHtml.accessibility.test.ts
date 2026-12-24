import { en, tr } from '@/i18n/translations';
import { buildMapHtml, type MapHtmlOptions } from '../mapHtml';

const options = {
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
} satisfies MapHtmlOptions;

type Element = {
  className: string;
  attributes: Record<string, string>;
  classList: { toggle: (name: string, on: boolean) => void };
  setAttribute: (name: string, value: string) => void;
};

/** Runs the page script against a stand-in for MapLibre; returns what it was given. */
function runPage(html: string) {
  const open = '<script>';
  const pageScript = html.slice(html.lastIndexOf(open) + open.length, html.lastIndexOf('</script>'));
  const mapOptions: Record<string, unknown>[] = [];
  const markers: Element[] = [];
  const element = (): Element => {
    const attributes: Record<string, string> = {};
    return {
      className: '',
      attributes,
      classList: { toggle: () => undefined },
      setAttribute: (name, value) => {
        attributes[name] = value;
      },
    };
  };
  const maplibregl = {
    Map: function FakeMap(given: Record<string, unknown>) {
      mapOptions.push(given);
      return { on: () => undefined, touchZoomRotate: { disableRotation: () => undefined } };
    },
    Marker: function FakeMarker({ element: root }: { element: Element }) {
      markers.push(root);
      const marker = {
        setLngLat: () => marker,
        addTo: () => marker,
        remove: () => undefined,
        getElement: () => root,
      };
      return marker;
    },
  };
  const window: Record<string, unknown> = { maplibregl };
  const document = {
    documentElement: { style: { setProperty: () => undefined } },
    createElement: (tag: string) => (tag === 'canvas' ? { getContext: () => ({}) } : element()),
  };
  new Function('window', 'document', 'maplibregl', 'setInterval', pageScript)(window, document, maplibregl, () => 0);
  const dispatch = (message: Record<string, unknown>) =>
    (window.__parkio_dispatch as (json: string) => void)(JSON.stringify(message));
  return { mapOptions: mapOptions[0] ?? {}, markers, dispatch };
}

/** A screen reader reads the map page like any other: in its language, with its names. */
describe.each([
  ['tr', tr],
  ['en', en],
] as const)('the map page for a screen reader (%s)', (locale, texts) => {
  const html = buildMapHtml({
    ...options,
    language: locale,
    labels: {
      map: texts['map.page.title'],
      toggleAttribution: texts['map.page.toggleAttribution'],
      userLocation: texts['map.page.userLocation'],
      approximateUserLocation: texts['map.page.approximateUserLocation'],
    },
  });

  it('says its language', () => {
    expect(html).toContain(`<html lang="${locale}">`);
  });

  it("gives MapLibre its words instead of the library's English ones", () => {
    expect(texts['map.page.title']).toBeTruthy();
    expect(runPage(html).mapOptions.locale).toEqual({
      'Map.Title': texts['map.page.title'],
      'AttributionControl.ToggleAttribution': texts['map.page.toggleAttribution'],
    });
  });

  it('names the dot of the own position, and says when it is a rough one', () => {
    const page = runPage(html);
    page.dispatch({ op: 'setUserLocation', location: { lat: 38.42, lng: 27.14 } });
    const dot = page.markers.find((root) => root.className === 'pk-user');
    expect(dot?.attributes).toMatchObject({ role: 'img', 'aria-label': texts['map.page.userLocation'] });

    page.dispatch({ op: 'setUserLocation', location: { lat: 38.42, lng: 27.14 }, approximate: true });
    expect(dot?.attributes['aria-label']).toBe(texts['map.page.approximateUserLocation']);
  });
});

/** A pin is drawn smaller than a finger: a transparent area around it takes the press. */
describe('touch area of the map pins', () => {
  const html = buildMapHtml(options);
  const pageCss = html
    .slice(html.lastIndexOf('<style>'), html.lastIndexOf('</style>'))
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...pageCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: (match[1] ?? '').split(',').map((selector) => selector.trim()),
    declarations: match[2] ?? '',
  }));
  const declarationsOf = (selector: string) =>
    rules
      .filter(({ selectors }) => selectors.includes(selector))
      .map(({ declarations }) => declarations)
      .join(';');
  const value = (declarations: string, name: string) =>
    declarations.match(new RegExp(`(?:^|[;\\s])${name}:\\s*(-?[\\d.]+)(?:px)?`))?.[1];

  it.each(['pk-spot-pin', 'pk-muni-pin'])('.%s takes a finger', (pin) => {
    const own = declarationsOf(`.${pin}`);
    const around = declarationsOf(`.${pin}::before`);

    // Placed against the pin, not against the marker root.
    expect(own).toMatch(/position:\s*relative/);
    expect(around).toMatch(/content:\s*''/);
    expect(around).toMatch(/position:\s*absolute/);
    // Inset is counted from inside the border.
    const size = Number(value(own, 'width')) - 2 * Number(value(around, 'inset'));
    expect(size).toBeGreaterThanOrEqual(44);
    expect(around).not.toMatch(/background|border|pointer-events/);
  });
});
