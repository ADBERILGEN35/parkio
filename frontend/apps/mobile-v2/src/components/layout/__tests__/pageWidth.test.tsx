import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Fragment, type ReactElement } from 'react';
import { StyleSheet, Text, type ViewStyle } from 'react-native';
import { screen } from '@testing-library/react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { Sheet } from '@/components/ui/Sheet';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { lightTheme } from '@/theme/tokens';
import MainLayout from '../../../../app/(main)/_layout';
import TabsLayout from '../../../../app/(main)/(tabs)/_layout';
import ShareLayout from '../../../../app/(main)/share/_layout';
import AuthLayout from '../../../../app/(auth)/_layout';
import OnboardingLayout from '../../../../app/(onboarding)/_layout';
import SlidesScreen from '../../../../app/(onboarding)/slides';
import { pageColumn } from '../pageColumn';

type ScreenLayout = (props: { route: { name: string }; children: ReactElement }) => ReactElement;

interface NavigatorProps {
  screenLayout?: ScreenLayout;
  screenOptions?: { contentStyle?: ViewStyle; sceneStyle?: ViewStyle };
}

/** What the navigator under test was given. */
const mockGiven = jest.fn<void, [NavigatorProps]>();
const mockInFront = { current: true };

jest.mock('expo-router', () => {
  function Navigator(props: NavigatorProps) {
    mockGiven(props);
    return null;
  }
  Navigator.Screen = function Screen() {
    return null;
  };
  return {
    Stack: Navigator,
    Tabs: Navigator,
    Redirect: () => null,
    useFocusEffect: () => undefined,
    useIsFocused: () => mockInFront.current,
    usePathname: () => '/',
    useRouter: () => ({ push: jest.fn() }),
  };
});
jest.mock('@/features/share/ShareSourceSheet', () => ({ ShareSourceSheet: () => null }));

const APP = join(__dirname, '../../../../app');

/** Route names of one folder of `app/`, as its navigator knows them; a folder with a navigator of its own is one. */
function routesOf(folder: string, prefix = ''): string[] {
  return readdirSync(join(APP, folder)).flatMap((name) => {
    const path = join(folder, name);
    if (!statSync(join(APP, path)).isDirectory()) {
      return name.startsWith('_') ? [] : [prefix + name.replace(/\.tsx$/, '')];
    }
    return readdirSync(join(APP, path)).includes('_layout.tsx') ? [name] : routesOf(path, `${prefix}${name}/`);
  });
}

function widestOf(node: ReactTestInstance): number {
  let width = Infinity;
  for (let up = node.parent; up; up = up.parent) {
    const style = (StyleSheet.flatten(up.props.style as ViewStyle) ?? {}) as ViewStyle;
    if (typeof up.type === 'string' && typeof style.maxWidth === 'number') width = Math.min(width, style.maxWidth);
  }
  return width;
}

/**
 * Android 16 turns an app on a screen of 600 dp and more whatever its lock says (target 36): on a
 * tablet or an open foldable every form and button was as wide as the screen.
 */
describe('the widest column of a page', () => {
  beforeEach(() => {
    mockGiven.mockClear();
    useAuthStore.setState({ status: 'authenticated', sessionEndReason: null } as never);
  });
  afterEach(() => useAuthStore.setState({ status: 'anonymous', user: null }));

  // A map and the camera use the whole screen; a navigator inside another one limits its own pages.
  it.each([
    ['(main)', MainLayout, 'authenticated', ['(tabs)', 'share']],
    ['(main)/(tabs)', TabsLayout, 'authenticated', ['map']],
    ['(main)/share', ShareLayout, 'authenticated', ['camera']],
    ['(auth)', AuthLayout, 'anonymous', []],
    ['(onboarding)', OnboardingLayout, 'anonymous', []],
  ] as const)('limits every page of %s but the ones that fill the screen', (folder, Layout, status, full) => {
    useAuthStore.setState({ status } as never);
    renderWithProviders(<Layout />);
    const given = mockGiven.mock.lastCall?.[0];
    const layout: ScreenLayout = given?.screenLayout ?? (({ children }) => children);
    const widths = routesOf(folder).map((name) => {
      const page = renderWithProviders(layout({ route: { name }, children: <Text>{name}</Text> }));
      const width = widestOf(page.getByText(name));
      page.unmount();
      return [name, width] as const;
    });

    expect(widths.length).toBeGreaterThan(full.length);
    expect(widths.filter(([, width]) => width > 640).map(([name]) => name).sort()).toEqual([...full].sort());
    // Nothing changes on a phone: the widest one is under 500 dp.
    expect(widths.filter(([, width]) => width < 600)).toEqual([]);
    // The rest of the screen has the colour of the page, in the dark theme too.
    const beside = given?.screenOptions?.contentStyle ?? given?.screenOptions?.sceneStyle;
    expect(beside?.backgroundColor).toBe(lightTheme.colors.background);
  });

  it('limits the pages at the root, and leaves the navigators there to themselves', () => {
    const source = readFileSync(join(APP, '_layout.tsx'), 'utf8');
    expect(source).toContain("pageColumn(['(onboarding)', '(auth)', '(public)', '(main)'])");
    expect(source).toContain('screenLayout={');
  });

  it('turns the pages of the introduction by the width of their column', () => {
    // The window of a test is 750 wide.
    renderWithProviders(<SlidesScreen />);
    let slide = screen.getByText(tr['onboarding.slide1.title']).parent;
    while (slide && typeof StyleSheet.flatten(slide.props.style as ViewStyle)?.width !== 'number') {
      slide = slide.parent;
    }
    expect(StyleSheet.flatten(slide?.props.style as ViewStyle).width).toBe(640);
  });

  // The map fills the screen; what lies over it keeps to a column at its edge.
  it.each([
    ['app/(main)/(tabs)/map.tsx', 'topOverlay'],
    ['src/features/public-explore/PublicExploreScreen.tsx', 'topOverlay'],
    ['src/features/map/MapAreaStatusSheet.tsx', 'host'],
    ['src/features/map/SpotSheet.tsx', 'sheet'],
    ['src/features/map/MunicipalFacilitySheet.tsx', 'sheet'],
    // Pages that stand outside every navigator.
    ['src/providers/AppErrorBoundary.tsx', 'actions'],
    ['src/features/app-update/UpdateRequiredScreen.tsx', 'actions'],
  ])('%s limits its %s', (file, name) => {
    const source = readFileSync(join(APP, '..', file), 'utf8');
    expect(source).toMatch(new RegExp(`\\b${name}: \\{[^}]*\\bmaxWidth: PAGE_MAX_WIDTH\\b`));
    expect(source).toContain(`styles.${name}`);
  });

  // Its panel stays as wide as the screen: beside a narrower one the page would show undimmed.
  it('limits what a sheet holds', () => {
    renderWithProviders(
      <Sheet visible onClose={jest.fn()} title="Başlık">
        <Text>içerik</Text>
      </Sheet>,
    );
    const panel = StyleSheet.flatten(screen.getByTestId('sheet-panel').props.style as ViewStyle);
    // (750 - 640) / 2 on either side, and the padding that a phone has.
    expect(panel.paddingHorizontal).toBe(55 + 20);
    expect(panel.maxWidth).toBeUndefined();
  });
});

/** AY-16: iOS says an announcement over whatever page is open; the page it comes from may lie under that one. */
describe('a page that lies under another one', () => {
  function News({ text }: { text: string }) {
    useAnnounceOnIos(text);
    return null;
  }

  afterEach(() => {
    mockInFront.current = true;
    jest.restoreAllMocks();
  });

  it('says nothing until it is in front, also a page as wide as the screen', () => {
    const said = listenOnIos();
    const layout = pageColumn(['map']);
    const pages = () => (
      <>
        {['map', 'reports'].map((name) => (
          <Fragment key={name}>{layout({ route: { name }, children: <News text={name} /> })}</Fragment>
        ))}
      </>
    );
    mockInFront.current = false;
    const { rerender } = renderWithProviders(pages());
    expect(said()).toEqual([]);
    mockInFront.current = true;
    rerender(pages());
    expect(said()).toEqual(['map', 'reports']);
  });
});
