import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import type { User } from '@parkio/types';
import { useAuthStore } from '@/state/authStore';
import { SessionEndedError, useSessionMutation } from '../useSessionMutation';

const person = (id: string) => ({ id, email: `${id}@example.test`, roles: ['USER'] }) as unknown as User;
const auth = () => useAuthStore.getState();

/** A mutation that has been sent, and what the page and its callers learn of the answer. */
function sendMutation() {
  let settle!: { resolve: (answer: string) => void; reject: (error: Error) => void };
  const callbacks = { onSuccess: jest.fn(), onError: jest.fn(), onSettled: jest.fn() };
  const client = new QueryClient();
  const { result } = renderHook(
    () =>
      useSessionMutation({
        mutationFn: (_body: string) =>
          new Promise<string>((resolve, reject) => {
            settle = { resolve, reject };
          }),
        ...callbacks,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  let waited: unknown;
  return {
    callbacks,
    /** What a caller that waits for the mutation gets. */
    waited: () => waited,
    send: () =>
      act(async () => {
        void result.current.mutateAsync('body').then(
          (answer) => (waited = answer),
          (error: unknown) => (waited = error),
        );
      }),
    answers: () => act(async () => settle.resolve('answer')),
    fails: (error: Error) => act(async () => settle.reject(error)),
  };
}

describe('a mutation of the signed-in person', () => {
  beforeEach(() => act(() => auth().setSession(person('user-a'))));
  afterEach(() => act(() => auth().clearSession()));

  it.each<[string, () => void]>([
    ['nothing else happened', () => undefined],
    ['the session was refreshed', () => auth().setRefreshedSession(person('user-a'))],
  ])('hands on the answer when %s', async (_case, meanwhile) => {
    const mutation = sendMutation();
    await mutation.send();
    act(meanwhile);
    await mutation.answers();

    expect(mutation.callbacks.onSuccess.mock.calls[0].slice(0, 2)).toEqual(['answer', 'body']);
    expect(mutation.callbacks.onSettled.mock.calls[0].slice(0, 3)).toEqual(['answer', null, 'body']);
    expect(mutation.callbacks.onError).not.toHaveBeenCalled();
    expect(mutation.waited()).toBe('answer');
  });

  it('hands on the failure', async () => {
    const mutation = sendMutation();
    const failure = new NetworkError();
    await mutation.send();
    await mutation.fails(failure);

    expect(mutation.callbacks.onError.mock.calls[0].slice(0, 2)).toEqual([failure, 'body']);
    expect(mutation.callbacks.onSettled.mock.calls[0].slice(0, 3)).toEqual([undefined, failure, 'body']);
    expect(mutation.callbacks.onSuccess).not.toHaveBeenCalled();
    expect(mutation.waited()).toBe(failure);
  });

  describe.each<[string, () => void]>([
    ['the person has signed out', () => auth().clearSession()],
    [
      'another person is signed in',
      () => {
        auth().clearSession();
        auth().setSession(person('user-b'));
      },
    ],
  ])('when %s', (_case, meanwhile) => {
    it.each<[string, (mutation: ReturnType<typeof sendMutation>) => Promise<unknown>]>([
      ['the answer', (mutation) => mutation.answers()],
      ['the failure', (mutation) => mutation.fails(new NetworkError())],
    ])('drops %s', async (_what, arrives) => {
      const mutation = sendMutation();
      await mutation.send();
      act(meanwhile);
      await arrives(mutation);

      expect(mutation.callbacks.onSuccess).not.toHaveBeenCalled();
      expect(mutation.callbacks.onError).not.toHaveBeenCalled();
      expect(mutation.callbacks.onSettled).not.toHaveBeenCalled();
      expect(mutation.waited()).toBeInstanceOf(SessionEndedError);
    });
  });
});
