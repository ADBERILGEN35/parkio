import { StyleSheet } from 'react-native';
import { screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { FloatingOfflinePill } from '../FloatingOfflinePill';

const mockPathname = jest.fn(() => '/map');

jest.mock('expo-router', () => ({ usePathname: () => mockPathname() }));
jest.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => false }));

function pillStyle() {
  return StyleSheet.flatten(screen.getByTestId('offline-pill').props.style);
}

/** Insets of the test harness: top 47, bottom 34. */
describe('FloatingOfflinePill', () => {
  it('sits above the tab bar on a tab', () => {
    mockPathname.mockReturnValue('/map');
    renderWithProviders(<FloatingOfflinePill />);
    expect(pillStyle()).toMatchObject({ bottom: 34 + 92 });
    expect(pillStyle().top).toBeUndefined();
  });

  it.each(['/spots/0b8f6c3a-0000-4000-8000-000000000001', '/facilities/0b8f6c3a-0000-4000-8000-000000000002'])(
    'moves to the top on a detail screen, off its address line and action bar (%s)',
    (pathname) => {
      mockPathname.mockReturnValue(pathname);
      renderWithProviders(<FloatingOfflinePill />);
      expect(pillStyle()).toMatchObject({ top: 47 + 8 });
      expect(pillStyle().bottom).toBeUndefined();
    },
  );

  it('is left out on the offline start screen', () => {
    mockPathname.mockReturnValue('/session-restore');
    renderWithProviders(<FloatingOfflinePill />);
    expect(screen.queryByTestId('offline-pill')).toBeNull();
  });
});
