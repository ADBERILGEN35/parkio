import { buildMapHtml } from '../mapHtml';

const colors = {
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
};

/**
 * MapLibre places a marker with a transform from the map's top left corner, so its root element
 * must keep `.maplibregl-marker { position: absolute }`. The page's own style comes later and wins:
 * with `position: relative`, each marker moved down by the height of the markers before it.
 */
describe('map marker roots keep the MapLibre position', () => {
  const html = buildMapHtml({ center: { lat: 38.42, lng: 27.14 }, zoom: 12, mode: 'light', colors });
  const pageCss = html
    .slice(html.lastIndexOf('<style>'), html.lastIndexOf('</style>'))
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rootClasses = [...html.matchAll(/\bel\.className = '([\w-]+)'/g)].map((match) => match[1]);

  it('finds every marker root', () => {
    expect([...new Set(rootClasses)].sort()).toEqual([
      'pk-dest',
      'pk-marker',
      'pk-muni',
      'pk-parked',
      'pk-user',
    ]);
  });

  it.each(['pk-dest', 'pk-marker', 'pk-muni', 'pk-parked', 'pk-user'])(
    'does not set position on .%s',
    (rootClass) => {
      const rules = [...pageCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
        (selectors ?? '').split(',').some((selector) => selector.trim() === `.${rootClass}`),
      );
      expect(rules.length).toBeGreaterThan(0);
      for (const [, , declarations] of rules) {
        expect(declarations).not.toMatch(/(^|[;\s])position\s*:/);
      }
    },
  );
});
