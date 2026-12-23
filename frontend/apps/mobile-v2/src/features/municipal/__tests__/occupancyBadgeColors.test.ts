import { darkColors, lightColors } from '@/theme/tokens';
import { occupancyBadgeColors } from '../occupancyBadgeColors';

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe('municipal occupancy badge colours', () => {
  it.each([
    ['light', lightColors],
    ['dark', darkColors],
  ] as const)('keep the "out of date" text readable in the %s theme (WCAG AA, 4.5:1)', (mode, colors) => {
    const { fg, bg } = occupancyBadgeColors('stale_live', colors, mode);
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('give a full car park another colour than one with places', () => {
    const of = (state: 'live' | 'full') => occupancyBadgeColors(state, lightColors, 'light').bg;
    expect(of('full')).not.toBe(of('live'));
  });
});
