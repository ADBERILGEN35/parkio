import { useAuthStore } from '@/state/authStore';
import { chooseAccountLocale, sendUnsentLocale } from '../accountLocale';
import * as jsonStore from '../jsonStore';
import { readJson, removeJson } from '../jsonStore';

const mockUpdate = jest.fn();
jest.mock('../api', () => ({
  usersApi: { updateMyPreferences: (...args: unknown[]) => mockUpdate(...args) },
}));

const signIn = (id: string) => useAuthStore.setState({ status: 'authenticated', user: { id } as never });
const signedOut = () => useAuthStore.setState({ status: 'anonymous', user: null });
const sent = () => mockUpdate.mock.calls.map(([body]) => (body as { preferredLocale: string }).preferredLocale);

/** MC-09: mails, pushes and many notifications are written in the account's language. */
describe('a language choice reaches the account', () => {
  beforeEach(async () => {
    mockUpdate.mockReset();
    mockUpdate.mockResolvedValue({});
    await removeJson('locale-unsent');
    signedOut();
  });

  it('is sent at once while signed in, and only once', async () => {
    signIn('user-a');
    await chooseAccountLocale('en');
    await sendUnsentLocale();
    expect(mockUpdate.mock.calls).toEqual([[{ preferredLocale: 'en' }]]);
  });

  it('is sent also when the phone cannot store it', async () => {
    signIn('user-a');
    const failing = jest.spyOn(jsonStore, 'writeJson').mockResolvedValue(undefined);
    await chooseAccountLocale('en');
    failing.mockRestore();
    expect(sent()).toEqual(['en']);
  });

  it('is sent at the next start when it failed', async () => {
    signIn('user-a');
    mockUpdate.mockRejectedValueOnce(new Error('offline'));
    await chooseAccountLocale('en');
    await sendUnsentLocale();
    expect(sent()).toEqual(['en', 'en']);
  });

  it('is sent after the sign-in when it was made before', async () => {
    await chooseAccountLocale('en');
    expect(mockUpdate).not.toHaveBeenCalled();
    signIn('user-a');
    await sendUnsentLocale();
    expect(sent()).toEqual(['en']);
  });

  it('never changes the language of the next person on this phone', async () => {
    mockUpdate.mockRejectedValue(new Error('offline'));
    // Once as A's own choice, once made before A signed in.
    signIn('user-a');
    await chooseAccountLocale('en');
    signIn('user-b');
    await sendUnsentLocale();
    expect(sent()).toEqual(['en']);

    signedOut();
    await chooseAccountLocale('en');
    signIn('user-a');
    await sendUnsentLocale();
    signIn('user-b');
    await sendUnsentLocale();
    expect(sent()).toEqual(['en', 'en']);
  });

  it('ends with the last of two quick choices', async () => {
    signIn('user-a');
    let answer: () => void = () => undefined;
    mockUpdate.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    const first = chooseAccountLocale('en');
    while (mockUpdate.mock.calls.length === 0) await Promise.resolve();
    const second = chooseAccountLocale('tr');
    await new Promise((done) => setTimeout(done, 0));
    answer();
    await Promise.all([first, second]);
    expect(sent()).toEqual(['en', 'tr']);
    expect(await readJson('locale-unsent')).toBeNull();
  });

  it('ends with the last of three quick choices, also when it is the first one again', async () => {
    signIn('user-a');
    let answer: () => void = () => undefined;
    mockUpdate.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    const choices = [chooseAccountLocale('en')];
    while (mockUpdate.mock.calls.length === 0) await Promise.resolve();
    choices.push(chooseAccountLocale('tr'));
    await new Promise((done) => setTimeout(done, 0));
    choices.push(chooseAccountLocale('en'));
    await new Promise((done) => setTimeout(done, 0));
    answer();
    await Promise.all(choices);
    expect(sent().at(-1)).toBe('en');
    expect(await readJson('locale-unsent')).toBeNull();
  });
});
