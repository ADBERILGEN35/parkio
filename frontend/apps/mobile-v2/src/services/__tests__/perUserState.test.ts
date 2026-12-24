/**
 * #685: on a shared phone, user B must find none of user A's local data after A signs out (or
 * after A's session ends without a sign-out) and B signs in.
 */

import type { AuthResponse, Destination, GeocodeResult } from '@parkio/types';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useRecentSearches } from '@/features/map/hooks';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { usePlaceJustLeftStore } from '@/features/share/placeJustLeftStore';
import { useShareSessionStore } from '@/features/share/shareSessionStore';
import { useShareSheetStore } from '@/features/share/shareSheetStore';
import { useAssistantDestinationStore } from '@/features/smart-parking-assistant/assistantStore';
import { useAuthStore } from '@/state/authStore';
import { adoptSession, signOut } from '../auth';
import { readJson, removeJson, writeJson } from '../jsonStore';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '../secureStore';

// Hoisted above the imports: '../auth' gets this api.
jest.mock('../api', () => ({
  authApi: {
    logout: jest.fn(async () => undefined),
    logoutAll: jest.fn(async () => undefined),
    refresh: jest.fn(),
  },
}));


class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  async getItemAsync(key: string) {
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

/** Every key a per-user store persists, as the app writes them. */
const PER_USER_KEYS = ['share-draft', 'spa-assistant-destination', 'recent-searches', 'sr-prompt-shown'];

function signInResponse(id: string): AuthResponse {
  return {
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    user: { id, email: `${id}@parkio.dev`, roles: ['USER'], status: 'ACTIVE', emailVerified: true },
  } as AuthResponse;
}

const searchA: GeocodeResult = {
  id: 'place-a',
  displayName: 'Alsancak, Konak, İzmir',
  primary: 'Alsancak',
  secondary: 'Konak, İzmir',
  lat: 38.437,
  lng: 27.143,
};

const destinationA: Destination = {
  label: 'Kordon',
  latitude: 38.43,
  longitude: 27.14,
  source: 'GEOCODING',
  placeIdentity: null,
  subtitle: 'Konak',
};

/** A leaves something in every per-user store. */
async function leaveUserAData() {
  const draft = useShareDraftStore.getState();
  draft.setPhoto({ uri: '/doc/share-drafts/draft-a.jpg', width: 800, height: 600 });
  draft.setLocation({ latitude: 38.42, longitude: 27.13 }, { manual: true });
  draft.setDescription('A: kapının önü boş');
  draft.setAddressText('A: Kıbrıs Şehitleri Cd.');
  useAssistantDestinationStore.getState().setDestination(destinationA);
  const recent = renderHook(() => useRecentSearches());
  act(() => recent.result.current.push(searchA));
  recent.unmount();
  await writeJson('sr-prompt-shown', '2026-11-30');
  useShareSheetStore.getState().open('tab-bar');
  useShareSessionStore.getState().begin('my-spots', '/(main)/(tabs)/my-spots');
  usePlaceJustLeftStore.getState().offer({ latitude: 38.42, longitude: 27.13 }, Date.now());

  expect(await readJson('share-draft')).not.toBeNull();
  expect(await readJson('recent-searches')).toEqual([searchA]);
}

async function expectNoUserAData() {
  const draft = useShareDraftStore.getState();
  expect(draft.photo).toBeNull();
  expect(draft.location).toBeNull();
  expect(draft.description).toBe('');
  expect(draft.addressText).toBe('');
  expect(draft.resumableDraft).toBe(false);
  expect(useAssistantDestinationStore.getState().destination).toBeNull();
  expect(useShareSheetStore.getState().visible).toBe(false);
  expect(useShareSessionStore.getState().active).toBe(false);
  expect(usePlaceJustLeftStore.getState().place).toBeNull();
  expect(await readJson('share-draft')).toBeNull();
  expect(await readJson('recent-searches')).toBeNull();
  expect(await readJson('sr-prompt-shown')).toBeNull();
  expect(await readJson('spa-assistant-destination')).toEqual({ version: 1, destination: null });

  // What B's screens read when they mount, cold start included.
  const recent = renderHook(() => useRecentSearches());
  await waitFor(() => expect(recent.result.current.recent).toEqual([]));
  recent.unmount();
  await useShareDraftStore.getState().hydrate();
  await useAssistantDestinationStore.getState().hydrate();
  expect(useShareDraftStore.getState().description).toBe('');
  expect(useShareDraftStore.getState().resumableDraft).toBe(false);
  expect(useAssistantDestinationStore.getState().destination).toBeNull();
}

describe('per-user state on a shared phone (#685)', () => {
  beforeEach(async () => {
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await Promise.all([...PER_USER_KEYS, 'per-user-owner'].map((key) => removeJson(key)));
    await useShareDraftStore.getState().cancelAndClear();
    useAssistantDestinationStore.setState({ destination: null, hydrated: true });
  });

  afterEach(() => {
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it.each([
    ['signs out', undefined],
    ['signs out of all devices', { allDevices: true }],
  ])('leaves none of A’s data for B after A %s and B signs in', async (_label, options) => {
    await adoptSession(signInResponse('user-a'));
    await leaveUserAData();

    await signOut(options);
    await adoptSession(signInResponse('user-b'));

    expect(useAuthStore.getState().user?.id).toBe('user-b');
    await expectNoUserAData();
  });

  it('leaves none of A’s data for B when A’s session ended without a sign-out', async () => {
    await adoptSession(signInResponse('user-a'));
    await leaveUserAData();
    // E.g. the refresh token was revoked: the session ends, nothing signs out.
    useAuthStore.getState().clearSession();

    await adoptSession(signInResponse('user-b'));

    await expectNoUserAData();
  });

  it('drops the name and address of a sign-up that an older version kept, for the same person too', async () => {
    await adoptSession(signInResponse('user-a'));
    await writeJson('pending-profile', { email: 'user-a@parkio.dev', displayName: 'Old Name' });
    await adoptSession(signInResponse('user-a'));
    expect(await readJson('pending-profile')).toBeNull();
  });

  it('keeps A’s own share draft when A signs back in', async () => {
    await adoptSession(signInResponse('user-a'));
    useShareDraftStore.getState().setDescription('A: yarım kalan paylaşım');
    useAuthStore.getState().clearSession();

    await adoptSession(signInResponse('user-a'));

    expect(useShareDraftStore.getState().description).toBe('A: yarım kalan paylaşım');
  });
});
