import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import { useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useCreateSpot } from '@/features/share/useCreateSpot';
import * as api from '@/services/api';

const mockFiles = new Map<string, string>();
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
jest.mock('@/services/api', () => ({ parkingApi: { createParkingSpot: jest.fn() } }));
const createParkingSpot = api.parkingApi.createParkingSpot as jest.Mock;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

async function publishAndLoseTheAnswer() {
  const hook = renderHook(() => useCreateSpot(), { wrapper });
  await act(async () => {
    await expect(hook.result.current.publish()).rejects.toBeInstanceOf(NetworkError);
  });
  hook.unmount();
}

/** Android ended the app: the memory is gone, the stored draft is read again. */
async function restart() {
  const stored = new Map(mockFiles);
  const empty = useShareDraftStore.getInitialState();
  await act(async () => {
    useShareDraftStore.setState(empty, true);
    mockFiles.clear();
    stored.forEach((value, key) => mockFiles.set(key, value));
    await useShareDraftStore.getState().hydrate();
  });
}

const keySent = (call: number) => createParkingSpot.mock.calls[call][1] as string;

/** MM-13: the server had published it, and then refused the restored draft as a used photo. */
describe('publishing a draft that was restored after a restart', () => {
  beforeEach(() => {
    createParkingSpot.mockReset().mockRejectedValue(new NetworkError());
    const draft = useShareDraftStore.getState();
    draft.reset();
    draft.setPhoto({ uri: 'file://draft.jpg', width: 10, height: 10 });
    draft.setMediaId('00000000-0000-4000-8000-0000000007a1');
    draft.setLocation({ latitude: 38.4237, longitude: 27.1428 });
    draft.setLegalStatus('LEGAL');
  });

  it('sends the key of the first try for the same content, and a new one after an edit', async () => {
    await publishAndLoseTheAnswer();
    await restart();
    expect(useShareDraftStore.getState().resumableDraft).toBe(true);
    await publishAndLoseTheAnswer();
    expect(createParkingSpot.mock.calls[1][0]).toEqual(createParkingSpot.mock.calls[0][0]);
    expect(keySent(1)).toBe(keySent(0));

    act(() => useShareDraftStore.getState().setDescription('Kapının yanı'));
    await publishAndLoseTheAnswer();
    expect(keySent(2)).not.toBe(keySent(0));
  });
});
