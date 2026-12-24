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
