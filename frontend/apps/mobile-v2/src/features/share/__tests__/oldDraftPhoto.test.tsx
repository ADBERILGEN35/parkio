import type { ReactNode } from 'react';
import { act, fireEvent, renderHook, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import type { Translator } from '@/i18n/LocaleProvider';
import { tr, type TranslationKey } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import * as api from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import TabsLayout from '../../../../app/(main)/(tabs)/_layout';
import ShareWizardScreen from '../../../../app/(main)/share';
import { publishErrorMessage } from '../publishErrorMessage';
import { useShareSheetStore } from '../shareSheetStore';
import { useShareDraftStore } from '../state/shareDraftStore';
import { useCreateSpot } from '../useCreateSpot';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockPush = jest.fn();
const mockFiles = new Map<string, string>();

jest.mock('expo-router', () => {
  function Tabs() {
    return null;
  }
  Tabs.Screen = function TabScreen() {
    return null;
  };
  return {
    Tabs,
    usePathname: () => '/map',
    useRouter: () => ({ back: jest.fn(), push: mockPush, replace: jest.fn(), dismissAll: jest.fn() }),
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('@/services/api', () => ({ parkingApi: { createParkingSpot: jest.fn() } }));
jest.mock('@/services/jsonStore', () => ({
  readJson: jest.fn(async (key: string) => JSON.parse(mockFiles.get(key) ?? 'null')),
  writeJson: jest.fn(async (key: string, value: unknown) => void mockFiles.set(key, JSON.stringify(value))),
  removeJson: jest.fn(async (key: string) => void mockFiles.delete(key)),
}));
jest.mock('@/features/share/prepareImage', () => ({
  deleteAppOwnedDraftPhoto: jest.fn(),
  deleteDraftPhoto: jest.fn(),
  draftPhotoExists: () => true,
}));
jest.mock('@/features/share/pickMedia', () => ({ takeLostGalleryPick: async () => null }));
jest.mock('@/features/share/useShareWizardBack', () => ({
  useShareWizardBack: () => ({ cancelConfirmVisible: false }),
}));
jest.mock('@/features/share/useDraftUpload', () => ({ useDraftUpload: () => ({}) }));
jest.mock('@/features/share/steps/PhotoStep', () => ({ PhotoStep: () => null }));
jest.mock('@/features/share/steps/LocationStep', () => ({ LocationStep: () => null }));
jest.mock('@/components/navigation/AppTabBar', () => ({ AppTabBar: () => null }));

const createParkingSpot = api.parkingApi.createParkingSpot as jest.Mock;
const t = ((key: TranslationKey) => tr[key]) as Translator;

const START = Date.parse('2026-12-24T09:00:00Z');
const minutes = (count: number) => count * 60_000;
const atMinute = (count: number) => jest.setSystemTime(START + minutes(count));

const state = () => useShareDraftStore.getState();

/** A complete draft whose photo was chosen at minute 0. */
function completeDraft() {
  atMinute(0);
  state().reset();
  state().setPhoto({ uri: 'file://draft.jpg', width: 10, height: 10 });
  state().setMediaId('00000000-0000-4000-8000-0000000007a1');
  state().setUpload('ready', 1);
  state().setLocation({ latitude: 38.4237, longitude: 27.1428 }, { source: 'gps', accuracy: 8 });
  state().setLegalStatus('LEGAL');
  state().setDescription('Eczanenin önü');
}

async function publish(): Promise<unknown> {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result, unmount } = renderHook(() => useCreateSpot(), { wrapper });
  let failure: unknown = null;
  await act(async () => {
    await result.current.publish().catch((error: unknown) => {
      failure = error;
    });
  });
  unmount();
  return failure;
}

/** The app starts again: only what the draft has saved is left. */
async function restart(atThatMinute: number) {
  await act(async () => undefined);
  const stored = new Map(mockFiles);
  await act(async () => {
    useShareDraftStore.setState(useShareDraftStore.getInitialState(), true);
    mockFiles.clear();
    stored.forEach((value, key) => mockFiles.set(key, value));
    atMinute(atThatMinute);
    await state().hydrate();
  });
}

const TOO_OLD = /30 dakikadan eski/;

/**
 * MB-5: the server counts its 30 minutes from the create, so only the phone knows how old the
 * picture is. A place is never published as free now with a photo of an hour ago.
 */
describe('a draft whose photo is more than 30 minutes old', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: START,
      doNotFake: [
        'cancelAnimationFrame', 'clearImmediate', 'clearInterval', 'clearTimeout', 'hrtime', 'nextTick',
        'performance', 'queueMicrotask', 'requestAnimationFrame', 'setImmediate', 'setInterval', 'setTimeout',
      ],
    });
    jest.clearAllMocks();
    createParkingSpot.mockRejectedValue(new NetworkError());
    completeDraft();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is not published: back to the photo step for a new one, and the words say why', async () => {
    atMinute(31);

    const failure = await publish();

    expect(createParkingSpot).not.toHaveBeenCalled();
    let words = '';
    act(() => {
      words = publishErrorMessage(failure, t);
    });
    expect(words).toMatch(TOO_OLD);
    expect(state().photo).toBeNull();
    expect(state().mediaId).toBeNull();
    expect(state().step).toBe('photo');
    // The fix is as old as the photo; what the driver wrote stays.
    expect(state().location).toBeNull();
    expect(state().description).toBe('Eczanenin önü');
  });

  it('is not younger after an edit', async () => {
    atMinute(29);
    state().setDescription('Eczanenin önü, gölgede');
    atMinute(31);

    await publish();

    expect(createParkingSpot).not.toHaveBeenCalled();
  });

  it('keeps a pin the driver placed by hand', async () => {
    state().setLocation({ latitude: 38.43, longitude: 27.15 }, { manual: true });
    atMinute(31);

    const failure = await publish();
    act(() => void publishErrorMessage(failure, t));

    expect(state().location).toEqual({ latitude: 38.43, longitude: 27.15 });
  });

  it('takes the place just left with it, which is as old', async () => {
    state().setLocation({ latitude: 38.43, longitude: 27.15 }, { source: 'just-left' });
    atMinute(31);

    const failure = await publish();
    act(() => void publishErrorMessage(failure, t));

    expect(state().location).toBeNull();
  });

  it.each([
    ['keeps', 29, { latitude: 38.43, longitude: 27.15 }],
    ['loses', 31, null],
  ])('%s its pin on the place just left when a photo comes %d minutes after that, also after a restart', async (_verb, minute, pin) => {
    state().setLocation({ latitude: 38.43, longitude: 27.15 }, { source: 'just-left', leftAt: START });
    await restart(20);
    atMinute(minute);
    state().setPhoto({ uri: 'file://another.jpg', width: 10, height: 10 });

    expect(state().location).toEqual(pin);
  });

  it.each([
    ['by hand', () => state().setLocation({ latitude: 38.43, longitude: 27.15 }, { manual: true })],
    ['with an address', () => state().pickAddress('Alsancak, İzmir', { latitude: 38.43, longitude: 27.15 })],
  ])('keeps a pin the driver placed %s when another photo is taken', (_how, place) => {
    place();
    atMinute(31);
    state().setPhoto({ uri: 'file://another.jpg', width: 10, height: 10 });

    expect(state().location).toEqual({ latitude: 38.43, longitude: 27.15 });
  });

  it('is published in time, and its lost answer can be asked for a few minutes longer', async () => {
    atMinute(29);
    await publish();
    expect(createParkingSpot).toHaveBeenCalledTimes(1);

    atMinute(31);
    await publish();
    expect(createParkingSpot).toHaveBeenCalledTimes(2);
    expect(createParkingSpot.mock.calls[1]).toEqual(createParkingSpot.mock.calls[0]);

    atMinute(36);
    await publish();
    expect(createParkingSpot).toHaveBeenCalledTimes(2);
  });

  it('is offered after a restart only with a new photo', async () => {
    await restart(31);
    expect(state().resumableDraft).toBe(true);
    act(() => useShareSheetStore.getState().open('tab-bar'));
    renderWithProviders(
      <ToastProvider>
        <TabsLayout />
      </ToastProvider>,
    );

    expect(screen.getByText(TOO_OLD)).toBeOnTheScreen();
    fireEvent.press(screen.getByText('Devam et'));

    expect(mockPush).toHaveBeenCalledWith('/(main)/share');
    expect(state().photo).toBeNull();
    expect(state().step).toBe('photo');
    expect(state().description).toBe('Eczanenin önü');
  });

  it('stops at the next press in a wizard that was left open', async () => {
    renderWithProviders(
      <ToastProvider>
        <ShareWizardScreen />
      </ToastProvider>,
    );
    await act(async () => undefined);
    expect(state().step).toBe('photo');
    atMinute(31);

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Devam et' })));

    expect(state().step).toBe('photo');
    expect(state().photo).toBeNull();
    expect(screen.getByText(TOO_OLD)).toBeOnTheScreen();
  });
});
