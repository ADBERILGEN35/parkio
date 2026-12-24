import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ComponentType, ReactNode } from 'react';
import { act, screen } from '@testing-library/react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import type { PublicSpot } from '@parkio/types';
import { meKeys, parkingKeys } from '@/data/keys';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockId = '0b8f6c3a-0000-4000-8000-0000000000c1';
const PERSON = 'driver@parkio.test';
const APP = join(__dirname, '../../../../app');

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: () => null,
  Stack: { Screen: () => null },
  useFocusEffect: () => undefined,
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ id: mockId, email: 'driver@parkio.test' }),
  useNavigation: () => ({ addListener: () => () => undefined, dispatch: jest.fn(), setOptions: jest.fn() }),
  usePathname: () => '/',
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
// No answer comes: each page shows what it has on its own.
jest.mock('@/services/api', () => {
  const service = new Proxy({}, { get: () => () => new Promise(() => undefined) });
  return new Proxy({}, { get: (_target, name) => (name === '__esModule' ? true : service) });
});
jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: true, smartParkingAssistant: true, publicExplore: true },
  },
}));
jest.mock('@/features/account/deleteAccount', () => ({
  ...jest.requireActual<object>('@/features/account/deleteAccount'),
  accountDeletionOutcome: () => 'started',
}));
jest.mock('@gorhom/bottom-sheet', () => ({ __esModule: true, default: () => null }));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/map/hooks', () => ({
  useAccessPolicy: () => ({ data: undefined }),
  useLocation: () => ({
    status: 'unknown',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    accuracy: null,
    fixedAt: null,
    error: null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  }),
}));
jest.mock('@/features/share/pickMedia', () => ({ takeLostGalleryPick: async () => null }));
jest.mock('@/features/share/prepareImage', () => ({ deleteDraftPhoto: jest.fn(), draftPhotoExists: () => false }));
jest.mock('expo-camera', () => ({
  CameraView: () => null,
  PermissionStatus: { UNDETERMINED: 'undetermined' },
  useCameraPermissions: () => [{ granted: true, canAskAgain: true, status: 'granted' }, jest.fn(), jest.fn()],
}));
jest.mock('expo-location', () => ({}));

const SPOT = {
  id: mockId,
  latitude: 38.43,
  longitude: 27.14,
  addressText: 'Örnek Sokak, Konak',
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'VERIFIED',
  createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  updatedAt: new Date(Date.now() - 60_000).toISOString(),
} as unknown as PublicSpot;

/** The headings of every page, in their order: its own name first, then the names of its parts. */
const HEADINGS: Record<string, readonly string[]> = {
  '(auth)/account-deletion': [tr['accountDeletion.startedTitle']],
  '(auth)/check-email': [tr['auth.checkEmail.title']],
  '(auth)/forgot-password': [tr['auth.forgot.title']],
  '(auth)/login': [tr['auth.login.title']],
  '(auth)/register': [tr['auth.register.title']],
  '(auth)/reset-password': [tr['auth.reset.openLinkTitle']],
  '(auth)/verify-email': [tr['auth.verify.title']],
  '(main)/(tabs)/leaderboard': [tr['leaderboard.title']],
  '(main)/(tabs)/my-spots': [tr['mySpots.title']],
  '(main)/(tabs)/profile': [PERSON],
  '(main)/facilities/[id]': [tr['map.municipal.detail.title']],
  '(main)/impact': [tr['impact.title']],
  '(main)/moderation/[id]': [tr['mod.case.title']],
  '(main)/moderation/analytics': [tr['mod.analytics.title']],
  '(main)/moderation/index': [tr['mod.title']],
  '(main)/notifications': [tr['notifications.title']],
  '(main)/profile/about': [tr['profile.about.title']],
  '(main)/profile/change-password': [tr['profile.password.title']],
  '(main)/profile/delete-account': [
    tr['accountDeletion.title'],
    tr['accountDeletion.goneTitle'],
    tr['accountDeletion.staysTitle'],
    tr['accountDeletion.effectTitle'],
  ],
  '(main)/profile/edit': [tr['profile.menu.account']],
  '(main)/profile/parking-history': [tr['parkingSession.history.title']],
  '(main)/profile/preferences': [tr['profile.prefs.title']],
  '(main)/profile/saved-places': [tr['savedPlaces.title']],
  '(main)/profile/vehicle': [tr['profile.vehicle.title']],
  '(main)/reports': [tr['reports.title']],
  '(main)/share/camera': [tr['share.camera.hint']],
  '(main)/share/index': [tr['share.title']],
  '(main)/smart-return': [tr['smartReturn.title']],
  '(main)/spots/[id]': [SPOT.addressText ?? ''],
  '(main)/suspended': [tr['auth.suspended.title'], tr['auth.suspended.appeal.title']],
  '(onboarding)/language': ['Parkio'],
  '(onboarding)/permissions': [tr['onboarding.permission.location.title']],
  '(onboarding)/slides': [
    tr['onboarding.slide1.title'],
    tr['onboarding.slide2.title'],
    tr['onboarding.slide3.title'],
  ],
  '(onboarding)/welcome': ['Parkio'],
  '(public)/explore': [tr['publicExplore.title']],
  '+not-found': [tr['notFound.title']],
  'session-restore': [tr['auth.restorePending.title']],
};

/** Pages without one. The map is all map and controls: the list over it has the heading. */
const WITHOUT = ['(main)/(tabs)/map', 'index'];

/** What a page has to have been told before it shows itself. */
const ANSWERS: Record<string, [readonly unknown[], unknown]> = {
  '(main)/profile/delete-account': [meKeys.accountDeletion(), { erasureRequestId: null, status: 'NONE' }],
  '(main)/spots/[id]': [parkingKeys.spot(mockId), SPOT],
};

function pagesOf(folder: string): string[] {
  return readdirSync(join(APP, folder)).flatMap((name) => {
    const path = folder ? `${folder}/${name}` : name;
    if (statSync(join(APP, path)).isDirectory()) return pagesOf(path);
    return name.startsWith('_') || name.startsWith('+native-intent') ? [] : [path.replace(/\.tsx$/, '')];
  });
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');

function sessionOf(page: string) {
  if (page === '(main)/suspended') return 'suspended';
  if (page === 'session-restore') return 'restorePending';
  return page.startsWith('(main)') ? 'authenticated' : 'anonymous';
}

/**
 * AY-22: with a screen reader one goes from heading to heading, and the first one says where one is.
 * Eleven pages had none, and the sign-in pages had an empty one above theirs.
 */
describe('the headings of the pages', () => {
  afterEach(() => act(() => useAuthStore.setState({ status: 'anonymous', user: null })));

  it('are laid down for every page', () => {
    expect([...Object.keys(HEADINGS), ...WITHOUT].sort()).toEqual(pagesOf('').sort());
  });

  it.each(Object.entries(HEADINGS))('%s', async (page, headings) => {
    const user = { id: 'staff-1', email: PERSON, roles: ['ADMIN'], status: 'ACTIVE', emailVerified: true };
    useAuthStore.setState({ status: sessionOf(page), user } as never);
    const { default: Page } = jest.requireActual<{ default: ComponentType }>(join(APP, `${page}.tsx`));
    const { queryClient } = renderWithProviders(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    const answer = ANSWERS[page];
    await act(async () => {
      if (answer) queryClient.setQueryData(...answer);
      // It reaches the page with the next timer.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryAllByRole('header').map(textOf)).toEqual(headings);
  });
});
