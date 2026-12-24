import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MunicipalAccessBadge } from '../MunicipalAccessBadge';

let mockThemeMode: 'light' | 'dark' = 'light';

jest.mock('@/theme/ThemeProvider', () => {
  const tokens = jest.requireActual('@/theme/tokens');
  return {
    ThemeProvider: ({ children }: { children: ReactNode }) => children,
    useTheme: () => (mockThemeMode === 'dark' ? tokens.darkTheme : tokens.lightTheme),
  };
});

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe.each(['light', 'dark'] as const)('car park access badge in the %s theme', (mode) => {
  it.each(['PUBLIC', 'RESTRICTED', 'UNKNOWN'] as const)(
    'keeps its words readable for %s (WCAG AA, 4.5:1)',
    (access) => {
      mockThemeMode = mode;
      const { toJSON } = renderWithProviders(<MunicipalAccessBadge access={access} />);

      const words = screen.getByText(tr[`map.municipal.access.${access}`]);
      const { color } = StyleSheet.flatten(words.props.style) as { color: string };
      const fill = /"backgroundColor":"(#[0-9A-F]{6})"/i.exec(JSON.stringify(toJSON()))?.[1] ?? '';
      expect(contrast(color, fill)).toBeGreaterThanOrEqual(4.5);
    },
  );
});
