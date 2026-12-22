import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { StyleSheet } from 'react-native';
import { screen, waitFor } from '@testing-library/react-native';
import { Checkbox } from '@/components/ui/Checkbox';
import { TextField } from '@/components/ui/TextField';
import { CountdownText } from '@/components/spots/CountdownText';
import { statusVisual } from '@/components/spots/statusVisuals';
import { WizardProgress } from '@/components/ui/WizardProgress';
import { renderWithProviders } from '@/test/renderWithProviders';
import {
  darkColors,
  darkTheme,
  freshnessTextColor,
  lightColors,
  lightTheme,
  type Theme,
  type ThemeColors,
} from '../tokens';

// The user chose the dark theme.
jest.mock('@/services/jsonStore', () => ({
  readJson: async (key: string) => (key === 'appearance' ? 'dark' : null),
  writeJson: async () => undefined,
}));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two opaque colours. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const THEMES: [string, ThemeColors, Theme][] = [
  ['light', lightColors, lightTheme],
  ['dark', darkColors, darkTheme],
];
const STATUSES = [
  'ACTIVE',
  'VERIFIED',
  'PENDING_REVIEW',
  'SUSPICIOUS',
  'PENDING_VALIDATION',
  'FILLED',
  'EXPIRED',
  'REJECTED',
  'REVIEW_FAILED',
] as const;
const TEXT_INKS = [
  'onSurface',
  'onSurfaceVariant',
  'outline',
  'primaryInk',
  'secondary',
  'tertiary',
  'error',
] as const;
const SURFACES = [
  'background',
  'surface',
  'surfaceContainer1',
  'surfaceContainer2',
  'surfaceContainer3',
  'surfaceContainer4',
  'primaryFixed',
] as const;

/** The pairs of `inks` on `surfaces` below `minimum`, with their ratio. */
function below(
  minimum: number,
  colors: ThemeColors,
  inks: readonly (keyof ThemeColors)[],
  surfaces: readonly (keyof ThemeColors)[],
): string[] {
  return inks.flatMap((ink) =>
    surfaces
      .map((surface) => ({ surface, ratio: contrast(colors[ink], colors[surface]) }))
      .filter(({ ratio }) => ratio < minimum)
      .map(({ surface, ratio }) => `${ink} on ${surface}: ${ratio.toFixed(2)}`),
  );
}

// WCAG 2.x AA: 4.5:1 for text (1.4.3), 3:1 for the parts that show a control and its state (1.4.11).
describe.each(THEMES)('contrast in the %s theme', (_name, colors, theme) => {
  it('is at least 4.5:1 for every text colour on every surface', () => {
    expect(below(4.5, colors, TEXT_INKS, SURFACES)).toEqual([]);
    expect(contrast(colors.onPrimary, colors.primary)).toBeGreaterThanOrEqual(4.5);
  });

  // These colours come from a function, so the scan for `colors.primary` below cannot see them.
  it.each([1, 0.5, 0.1])('is at least 4.5:1 for the countdown with %d of the time left', (fraction) => {
    for (const surface of SURFACES) {
      expect(contrast(freshnessTextColor(fraction, theme), colors[surface])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(STATUSES)('is at least 4.5:1 for the label of a spot that is %s', (status) => {
    for (const surface of SURFACES) {
      expect(contrast(statusVisual(status, theme).fg, colors[surface])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('is at least 3:1 for the border of a control and for a focused or chosen one', () => {
    const behindControls = ['background', 'surface', 'surfaceContainer1', 'surfaceContainer2'] as const;
    expect(below(3, colors, ['controlBorder', 'primary'], behindControls)).toEqual([]);
    // The white knob of a switch that is off.
    expect(contrast('#FFFFFF', colors.controlBorder)).toBeGreaterThanOrEqual(3);
  });
});

describe('components in the dark theme', () => {
  it('writes the active wizard step in the readable blue', async () => {
    renderWithProviders(<WizardProgress steps={['Fotoğraf', 'Konum']} activeIndex={0} />);
    await waitFor(() =>
      expect(StyleSheet.flatten(screen.getByText('Fotoğraf').props.style).color).toBe(darkColors.primaryInk),
    );
  });

  it('writes the countdown of a fresh spot in the readable blue', async () => {
    renderWithProviders(<CountdownText remainingMs={540_000} fraction={0.9} />);
    await waitFor(() =>
      expect(StyleSheet.flatten(screen.getByText('09:00').props.style).color).toBe(darkColors.primaryInk),
    );
  });

  it('draws the edge of a field and of an empty checkbox', async () => {
    const { toJSON } = renderWithProviders(
      <>
        <TextField label="Ad" value="" />
        <Checkbox checked={false} onToggle={jest.fn()} label="Kabul" />
      </>,
    );
    await waitFor(() => {
      const borders = JSON.stringify(toJSON()).match(/"borderColor":"[^"]+"/g);
      expect(borders).toEqual(Array(2).fill(`"borderColor":"${darkColors.controlBorder}"`));
    });
  });
});

// The fill blue is too dark for text and icons on the dark theme's surfaces; they take `primaryInk`.
// The pins on a map keep it: they stand on the map, not on a surface.
it('no text or icon is drawn in the fill blue', () => {
  const root = join(__dirname, '..', '..', '..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
      return name.endsWith('.tsx') ? [path] : [];
    });
  const offenders = [...files(join(root, 'src')), ...files(join(root, 'app'))].flatMap((path) =>
    [...readFileSync(path, 'utf8').matchAll(/<(?:AppText|MaterialCommunityIcons)\b[^>]*?color=\{([^}]*)\}/g)]
      .filter(([tag, color]) => /colors\.primary\b/.test(color) && !/primaryFixedDim/.test(color) && !/map-marker"/.test(tag))
      .map(([, color]) => `${relative(root, path)}: ${color}`),
  );
  expect(offenders).toEqual([]);
});
