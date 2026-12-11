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

/**
 * MMAP-17: the check above only read rules whose whole selector is a root class and only looked for
 * `position`. A rule on a root with a class `applySelection` toggles (`.pk-marker.pk-selected`), on
 * `.maplibregl-marker`, or one that shifts a root with margin, top/left or transform moves every pin
 * just the same. This reads every rule whose last compound selector names a root, a class toggled
 * on a root, or MapLibre's marker class.
 */
const PLACEMENT = /(^|[;\s{])(position|margin(-[a-z]+)?|top|left|right|bottom|inset(-[a-z-]+)?|transform|translate)\s*:/;

function cssRules(css: string): { selectors: string[]; declarations: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: (match[1] ?? '').split(',').map((selector) => selector.trim()),
    declarations: match[2] ?? '',
  }));
}

/** Classes of the element a selector styles: its last compound (`.a .b.c` -> b, c). */
function targetClasses(selector: string): string[] {
  const compounds = selector.split(/\s*[\s>+~]\s*/).filter(Boolean);
  const last = compounds[compounds.length - 1] ?? '';
  return [...last.matchAll(/\.([\w-]+)/g)].map((match) => match[1] ?? '');
}

function rulesMovingARoot(html: string): string[] {
  const pageCss = html
    .slice(html.lastIndexOf('<style>'), html.lastIndexOf('</style>'))
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const roots = new Set([
    ...[...html.matchAll(/\bel\.className = '([\w-]+)'/g)].map((match) => match[1] ?? ''),
    // Classes toggled on a root element after it was made.
    ...[...html.matchAll(/(?:entry\.el|getElement\(\))\.classList\.toggle\('([\w-]+)'/g)].map(
      (match) => match[1] ?? '',
    ),
    'maplibregl-marker',
  ]);
  return cssRules(pageCss)
    .filter(({ selectors }) =>
      selectors.some((selector) => targetClasses(selector).some((name) => roots.has(name))),
    )
    .filter(({ declarations }) => PLACEMENT.test(declarations))
    .map(({ selectors, declarations }) => `${selectors.join(', ')} { ${declarations.trim()} }`);
}

describe('no page rule moves a marker root (MMAP-17)', () => {
  const html = buildMapHtml({ center: { lat: 38.42, lng: 27.14 }, zoom: 12, mode: 'light', colors });

  it('reads the classes the page toggles on roots', () => {
    for (const name of ['pk-selected', 'pk-recommended', 'pk-muni-selected', 'pk-muni-recommended', 'pk-user-approx']) {
      expect(html).toContain(`classList.toggle('${name}'`);
    }
  });

  it('has none today', () => {
    expect(rulesMovingARoot(html)).toEqual([]);
  });

  it.each([
    '.pk-marker.pk-selected { position: relative; }',
    '.pk-muni-selected { margin-top: 4px; }',
    '.pk-recommended { top: 2px; }',
    '.maplibregl-marker { transform: none; }',
    '.pk-user.pk-user-approx { left: -8px; }',
    '@media (prefers-reduced-motion: reduce) { div > .pk-dest { inset: 0; } }',
  ])('catches %s', (rule) => {
    const withRule = html.replace(/<\/style>(?![\s\S]*<\/style>)/, `${rule}\n</style>`);
    expect(rulesMovingARoot(withRule)).toHaveLength(1);
  });

  it('lets a rule on the inner pin be', () => {
    const withRule = html.replace(
      /<\/style>(?![\s\S]*<\/style>)/,
      '.pk-selected .pk-spot-pin { transform: scale(1.2); }\n</style>',
    );
    expect(rulesMovingARoot(withRule)).toEqual([]);
  });
});

/**
 * #887's second half (review S1): the destination and parked-car pins carry a label under the pin,
 * so they are anchored at their top and moved up by half the pin. With the default centre anchor
 * the place sat in the middle of pin plus label. The offset is read against the pin's own CSS box,
 * so a resized pin needs its offset changed too.
 */
describe('each marker is anchored at the point it marks', () => {
  const html = buildMapHtml({ center: { lat: 38.42, lng: 27.14 }, zoom: 12, mode: 'light', colors });
  const pageCss = html
    .slice(html.lastIndexOf('<style>'), html.lastIndexOf('</style>'))
    .replace(/\/\*[\s\S]*?\*\//g, '');

  /** The options of the Marker made right after the root element of this class. */
  function markerOptions(rootClass: string): { anchor: string | null; offset: [number, number] | null } {
    const start = html.indexOf(`el.className = '${rootClass}'`);
    expect(start).toBeGreaterThan(-1);
    const options = html.slice(start).match(/new maplibregl\.Marker\(\{([^}]*)\}\)/)?.[1] ?? '';
    const anchor = options.match(/anchor:\s*'([\w-]+)'/)?.[1] ?? null;
    const offset = options.match(/offset:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/);
    return { anchor, offset: offset ? [Number(offset[1]), Number(offset[2])] : null };
  }

  /** Outer height of a pin from its rule: height plus top and bottom border. */
  function pinHeight(pinClass: string): number {
    const rule = cssRules(pageCss).find(({ selectors }) => selectors.includes(`.${pinClass}`));
    const declarations = rule?.declarations ?? '';
    const height = Number(declarations.match(/(?:^|[;\s])height:\s*(\d+(?:\.\d+)?)px/)?.[1]);
    const border = Number(declarations.match(/(?:^|[;\s])border:\s*(\d+(?:\.\d+)?)px/)?.[1] ?? 0);
    expect(height).toBeGreaterThan(0);
    return height + 2 * border;
  }

  it.each([
    ['pk-dest', 'pk-dest-pin'],
    ['pk-parked', 'pk-parked-pin'],
  ])('anchors .%s at the top and moves it up by half of .%s', (rootClass, pinClass) => {
    expect(markerOptions(rootClass)).toEqual({ anchor: 'top', offset: [0, -pinHeight(pinClass) / 2] });
  });

  it.each(['pk-marker', 'pk-muni'])('anchors .%s at its caret, the bottom', (rootClass) => {
    expect(markerOptions(rootClass)).toEqual({ anchor: 'bottom', offset: null });
  });

  it('centres the user dot', () => {
    expect(markerOptions('pk-user')).toEqual({ anchor: null, offset: null });
  });
});
