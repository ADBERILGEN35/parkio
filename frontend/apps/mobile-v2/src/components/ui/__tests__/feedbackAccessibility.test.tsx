import { AccessibilityInfo, Platform, Pressable, Text } from 'react-native';
import { fireEvent, screen } from '@testing-library/react-native';
import { ToastProvider, toastIconColor, useToast } from '@/providers/ToastProvider';
import { darkTheme, lightTheme } from '@/theme/tokens';
import { renderWithProviders } from '@/test/renderWithProviders';
import { TextArea } from '../TextArea';
import { TextField } from '../TextField';

const ERROR = 'Mevcut şifre hatalı.';

function liveAncestor(node: ReturnType<typeof screen.getByText>) {
  let current: typeof node | null = node;
  while (current) {
    if (current.props.accessibilityLiveRegion) return current;
    current = current.parent;
  }
  return null;
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('field errors', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['TextField', <TextField key="f" label="Mevcut şifre" value="" error={ERROR} />],
    ['TextArea', <TextArea key="a" label="Not" value="" error={ERROR} />],
  ])('%s puts its error in an alert live region', (_name, field) => {
    renderWithProviders(field);

    const region = liveAncestor(screen.getByText(ERROR));
    expect(region?.props.accessibilityLiveRegion).toBe('polite');
    expect(region?.props.accessibilityRole).toBe('alert');
  });

  it('says a new field error out loud on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');

    renderWithProviders(<TextField label="Mevcut şifre" value="" error={ERROR} />);

    expect(announce).toHaveBeenCalledWith(ERROR);
  });

  it('leaves it to the live region on Android', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();

    renderWithProviders(<TextField label="Mevcut şifre" value="" error={ERROR} />);

    expect(announce).not.toHaveBeenCalled();
  });
});

describe('toasts', () => {
  afterEach(() => jest.restoreAllMocks());

  function Trigger() {
    const toast = useToast();
    return (
      <Pressable accessibilityRole="button" onPress={() => toast.show('Profil kaydedildi.', 'success')}>
        <Text>show</Text>
      </Pressable>
    );
  }

  it('says a toast out loud on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    fireEvent.press(screen.getByText('show'));

    expect(announce).toHaveBeenCalledWith('Profil kaydedildi.');
  });

  it.each([lightTheme, darkTheme])('keeps the tone icons visible on the $mode pill', (theme) => {
    for (const tone of ['error', 'success'] as const) {
      const icon = toastIconColor(tone, theme.mode, theme.colors);
      expect(contrast(icon, theme.colors.inverseSurface)).toBeGreaterThanOrEqual(3);
    }
  });
});
