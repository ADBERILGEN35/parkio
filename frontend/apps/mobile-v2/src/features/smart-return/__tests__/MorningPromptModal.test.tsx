import { act, fireEvent } from '@testing-library/react-native';
import { Modal } from 'react-native';
import { NetworkError, ValidationError } from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { MorningPromptModal, type MorningPromptModalProps } from '../MorningPromptModal';

// Local wall-clock times, so the tests do not depend on the runner's time zone.
const at = (hours: number, minutes: number, seconds = 0) => new Date(2026, 10, 30, hours, minutes, seconds);

function props(overrides: Partial<MorningPromptModalProps> = {}): MorningPromptModalProps {
  return {
    visible: true,
    defaultTime: '18:30:00',
    onYes: jest.fn(async () => undefined),
    onNo: jest.fn(async () => undefined),
    onDismiss: jest.fn(),
    ...overrides,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('MorningPromptModal (#682)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('starts from the saved time when the settings arrive after the modal mounted (SHARE-08)', () => {
    jest.useFakeTimers({ now: at(8, 0) });
    // The map mounts the modal before the settings load, with an 18:00 fallback.
    const view = renderWithProviders(<MorningPromptModal {...props({ visible: false, defaultTime: '18:00' })} />);

    view.rerender(<MorningPromptModal {...props({ defaultTime: '19:30:00' })} />);

    expect(view.getByText('Tahmini dönüş 19:30')).toBeTruthy();
  });

  it('plans the saved time when the user answers yes', async () => {
    jest.useFakeTimers({ now: at(8, 0) });
    const onYes = jest.fn(async () => undefined);
    const view = renderWithProviders(<MorningPromptModal {...props({ onYes })} />);

    fireEvent.press(view.getByText('Evet, araçla'));
    await flush();

    expect(onYes).toHaveBeenCalledWith(18, 30);
  });

  it('starts at the next future quarter hour when the saved time has passed', () => {
    jest.useFakeTimers({ now: at(19, 5) });
    const view = renderWithProviders(<MorningPromptModal {...props()} />);

    expect(view.getByText('Tahmini dönüş 19:15')).toBeTruthy();
  });

  // AY-9: the chip was read as "Change time" alone, so the time that a "yes" sends was never heard.
  it('says the time that it would plan together with what the chip does', () => {
    jest.useFakeTimers({ now: at(8, 0) });
    const said = listenOnIos();
    const view = renderWithProviders(<MorningPromptModal {...props()} />);
    const chip = () => view.getByRole('button', { name: /^Tahmini dönüş/ });
    expect(chip()).toHaveAccessibleName('Tahmini dönüş 18:30, Saati değiştir');
    expect(chip()).toBeCollapsed();

    fireEvent.press(chip());
    expect(said()).toEqual([]);
    fireEvent.press(view.getByLabelText('15 dakika erken'));
    expect(chip()).toHaveAccessibleName('Tahmini dönüş 18:15, Saati değiştir');
    expect(chip()).toBeExpanded();
    // AY-16: a press on − or + said nothing of the time it led to.
    expect(said()).toEqual(['18:15']);
  });

  it('names the dark area behind the question, which closes it', () => {
    const onDismiss = jest.fn();
    const view = renderWithProviders(<MorningPromptModal {...props({ onDismiss })} />);
    fireEvent.press(view.getByRole('button', { name: 'Kapat' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('does not step below the first future minute', async () => {
    jest.useFakeTimers({ now: at(19, 5) });
    const onYes = jest.fn(async () => undefined);
    const view = renderWithProviders(<MorningPromptModal {...props({ onYes })} />);

    fireEvent.press(view.getByLabelText(/Saati değiştir$/));
    fireEvent.press(view.getByLabelText('15 dakika erken'));
    expect(view.getByText('Tahmini dönüş 19:06')).toBeTruthy();

    fireEvent.press(view.getByText('Evet, araçla'));
    await flush();
    expect(onYes).toHaveBeenCalledWith(19, 6);
  });

  it('refuses a time that passed while the prompt was open, in Turkish, without answering', async () => {
    jest.useFakeTimers({ now: at(19, 5) });
    const onYes = jest.fn(async () => undefined);
    const view = renderWithProviders(<MorningPromptModal {...props({ onYes })} />);
    fireEvent.press(view.getByLabelText(/Saati değiştir$/));
    fireEvent.press(view.getByLabelText('15 dakika erken'));

    act(() => {
      jest.setSystemTime(at(19, 20));
    });
    fireEvent.press(view.getByText('Evet, araçla'));
    await flush();

    expect(onYes).not.toHaveBeenCalled();
    expect(view.getByText('Seçtiğiniz saat geçti. İleri bir saat seçin.')).toBeTruthy();
    expect(view.getByText('Tahmini dönüş 19:30')).toBeTruthy();
  });

  it('shows a failed yes in Turkish and stays open (SHARE-09)', async () => {
    jest.useFakeTimers({ now: at(8, 0) });
    const onYes = jest.fn(() =>
      Promise.reject(
        new ValidationError(400, {
          code: 'INVALID_REQUEST',
          message: 'expectedReturnAt must be in the future',
          traceId: 't',
          timestamp: '2026-11-30T08:00:00Z',
        }),
      ),
    );
    const onDismiss = jest.fn();
    const view = renderWithProviders(<MorningPromptModal {...props({ onYes, onDismiss })} />);

    fireEvent.press(view.getByText('Evet, araçla'));
    await flush();

    expect(view.getByText('Seçtiğiniz saat geçti. İleri bir saat seçin.')).toBeTruthy();
    expect(view.queryByText(/expectedReturnAt/)).toBeNull();
    expect(view.getByText('Evet, araçla')).toBeTruthy();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('cannot be dismissed while an answer is being saved', async () => {
    jest.useFakeTimers({ now: at(8, 0) });
    let fail: (error: unknown) => void = () => {};
    const onYes = jest.fn(() => new Promise<undefined>((_resolve, reject) => (fail = reject)));
    const onDismiss = jest.fn();
    const view = renderWithProviders(<MorningPromptModal {...props({ onYes, onDismiss })} />);

    fireEvent.press(view.getByText('Evet, araçla'));
    act(() => view.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(onDismiss).not.toHaveBeenCalled();

    await act(async () => fail(new NetworkError()));
    expect(view.getByText('Evet, araçla')).toBeTruthy();
    act(() => view.UNSAFE_getByType(Modal).props.onRequestClose());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('shows a failed no in Turkish and stays open (SHARE-09)', async () => {
    jest.useFakeTimers({ now: at(8, 0) });
    const onNo = jest.fn(() => Promise.reject(new NetworkError('lost')));
    const view = renderWithProviders(<MorningPromptModal {...props({ onNo })} />);

    fireEvent.press(view.getByText('Hayır'));
    await flush();

    expect(view.getByText('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.')).toBeTruthy();
    expect(view.getByText('Hayır')).toBeTruthy();
  });

  it('offers no yes when no future time is left today', async () => {
    jest.useFakeTimers({ now: at(23, 59, 30) });
    const onYes = jest.fn(async () => undefined);
    const onNo = jest.fn(async () => undefined);
    const view = renderWithProviders(<MorningPromptModal {...props({ onYes, onNo })} />);

    expect(view.getByText('Bugün için ileri bir dönüş saati kalmadı.')).toBeTruthy();
    fireEvent.press(view.getByText('Evet, araçla'));
    fireEvent.press(view.getByText('Hayır'));
    await flush();

    expect(onYes).not.toHaveBeenCalled();
    expect(onNo).toHaveBeenCalledTimes(1);
  });
});
