import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { DeviceEventEmitter, Platform, StyleSheet, TextInput } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { AuthScreen } from '@/features/auth/AuthScreen';
import { renderWithProviders } from '@/test/renderWithProviders';
import { KeyboardSpace } from '../KeyboardSpace';
import { Sheet } from '../Sheet';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));

/** MC-02: Android 15+ draws edge to edge and does not make the window smaller for the keyboard. */
describe('forms and the Android keyboard', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The room left free at the lower end of the area. */
  const roomOf = (testID = 'keyboard-space') =>
    (StyleSheet.flatten(screen.getByTestId(testID).props.style).paddingBottom as number | undefined) ?? 0;

  /** The form's area is 700 high from y = 60; the keyboard then covers everything below y = 500. */
  async function openKeyboard(testID = 'keyboard-space', event = 'keyboardDidShow') {
    await act(async () => {
      fireEvent(screen.getByTestId(testID), 'layout', {
        persist: () => undefined,
        nativeEvent: { layout: { x: 0, y: 60, width: 360, height: 700 } },
      });
    });
    await act(async () => {
      DeviceEventEmitter.emit(event, {
        duration: 0,
        easing: 'keyboard',
        endCoordinates: { screenX: 0, screenY: 500, width: 360, height: 300 },
      });
    });
  }

  /** Android names the height without the system bars here: 684 for an area that ends at 760. */
  async function closeKeyboard() {
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {
        duration: 0,
        easing: 'keyboard',
        endCoordinates: { screenX: 0, screenY: 684, width: 360, height: 0 },
      });
    });
  }

  it.each([
    [
      'KeyboardSpace',
      () => (
        <KeyboardSpace>
          <TextInput />
        </KeyboardSpace>
      ),
    ],
    [
      'AuthScreen',
      () => (
        <AuthScreen title="Sign in">
          <TextInput />
        </AuthScreen>
      ),
    ],
  ])('%s ends above the keyboard on Android and takes all the room back after it', async (_name, render) => {
    jest.replaceProperty(Platform, 'OS', 'android');
    renderWithProviders(render());
    await openKeyboard();
    // From 500, the upper edge of the keyboard, to 760.
    expect(roomOf()).toBe(260);
    await closeKeyboard();
    expect(roomOf()).toBe(0);
  });

  it('leaves no strip under a sheet either', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    renderWithProviders(
      <Sheet visible onClose={() => undefined}>
        <TextInput />
      </Sheet>,
    );
    await openKeyboard('sheet-host');
    expect(roomOf('sheet-host')).toBe(260);
    await closeKeyboard();
    expect(roomOf('sheet-host')).toBe(0);
  });

  it('leaves the area alone on iOS, where the scroll view makes the room itself', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    renderWithProviders(
      <KeyboardSpace>
        <TextInput />
      </KeyboardSpace>,
    );
    await openKeyboard();
    expect(roomOf()).toBe(0);
  });

  /** These screens have no scroll view that makes the room on iOS: the area does it there too. */
  it.each([
    [
      'AuthScreen',
      'keyboard-space',
      () => (
        <AuthScreen title="Sign in">
          <TextInput />
        </AuthScreen>
      ),
    ],
    [
      'Sheet',
      'sheet-host',
      () => (
        <Sheet visible onClose={() => undefined}>
          <TextInput />
        </Sheet>
      ),
    ],
  ])('%s ends above the keyboard on iOS', async (_name, testID, render) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    renderWithProviders(render());
    await openKeyboard(testID, 'keyboardWillShow');
    expect(roomOf(testID)).toBe(260);
  });

  /** `automaticallyAdjustKeyboardInsets` exists on iOS only: alone it leaves Android covered. */
  it('is used by every screen that counts on the scroll view for iOS', () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? sources(join(dir, entry.name))
          : entry.name.endsWith('.tsx') && !entry.name.includes('.test.')
            ? [join(dir, entry.name)]
            : [],
      );
    const root = join(__dirname, '../../../..');
    const files = [...sources(join(root, 'app')), ...sources(join(root, 'src'))]
      .map((file) => ({ file, text: readFileSync(file, 'utf8') }))
      .filter(({ text }) => /<ScrollView[^>]*automaticallyAdjustKeyboardInsets/s.test(text));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter(({ text }) => !text.includes('<KeyboardSpace')).map(({ file }) => file)).toEqual([]);
  });
});
