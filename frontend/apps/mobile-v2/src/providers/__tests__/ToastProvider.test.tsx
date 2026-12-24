import { Pressable, Text } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import { ToastProvider, useToast, type ToastTone } from '../ToastProvider';

const SHORT = 'Kaydedildi.';
/** 100 characters. */
const LONG = 'Paylaşımınız kaydedildi. Fotoğrafınız doğrulanınca haritada görünecek; durumunu Yerlerim sayfasından';

function Page({ message, tone }: { message: string; tone?: ToastTone }) {
  const toast = useToast();
  return (
    <Pressable accessibilityRole="button" onPress={() => toast.show(message, tone)}>
      <Text>{`show ${tone}`}</Text>
    </Pressable>
  );
}

function open(...messages: [string, ToastTone][]) {
  renderWithProviders(
    <ToastProvider>
      {messages.map(([message, tone]) => (
        <Page key={`${message}${tone}`} message={message} tone={tone} />
      ))}
    </ToastProvider>,
  );
}
const show = (tone: ToastTone) => fireEvent.press(screen.getByText(`show ${tone}`));
const pass = (ms: number) => act(() => jest.advanceTimersByTime(ms));

/** AY-20: every message went after 3.2 seconds, long or short, and none could be put away or kept. */
describe('messages over the page', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each<[string, string, ToastTone, number]>([
    ['a short message four seconds', SHORT, 'success', 4_000],
    ['a long message the time to read it', LONG, 'neutral', 2_000 + 60 * LONG.length],
    ['a short error ten seconds', SHORT, 'error', 10_000],
    ['a very long error the time to read it', `${LONG} ${LONG}`, 'error', 2_000 + 60 * (2 * LONG.length + 1)],
  ])('give %s', (_name, message, tone, time) => {
    open([message, tone]);
    show(tone);
    pass(time - 100);
    expect(screen.getByText(message)).toBeOnTheScreen();
    pass(200);
    expect(screen.queryByText(message)).not.toBeOnTheScreen();
  });

  it('go at a press, which a screen reader is told of', () => {
    open([SHORT, 'error']);
    show('error');
    const message = screen.getByRole('button', { name: SHORT });
    expect(message.props.accessibilityHint).toBe('Mesajı kapatır');
    fireEvent.press(message);
    expect(screen.queryByText(SHORT)).not.toBeOnTheScreen();
  });

  it('stand there once when the same is said again, for the whole time from then on', () => {
    const said = listenOnIos();
    open([SHORT, 'success']);
    show('success');
    pass(3_000);
    show('success');
    expect(screen.getAllByText(SHORT)).toHaveLength(1);
    // Heard again: it is the answer to another press.
    expect(said()).toEqual([SHORT, SHORT]);
    pass(3_000);
    expect(screen.getByText(SHORT)).toBeOnTheScreen();
    pass(1_100);
    expect(screen.queryByText(SHORT)).not.toBeOnTheScreen();
  });

  it('are each read alone: a new one does not read the older ones again', () => {
    const said = listenOnIos();
    open([SHORT, 'success'], [LONG, 'error']);
    show('success');
    show('error');
    const first = liveRegionOf(screen.getByText(SHORT));
    const second = liveRegionOf(screen.getByText(LONG));
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first === second).toBe(false);
    expect(said()).toEqual([SHORT, LONG]);
  });
});
