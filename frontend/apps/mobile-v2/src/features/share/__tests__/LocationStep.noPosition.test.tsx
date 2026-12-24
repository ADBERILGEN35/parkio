import { act, fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

const mockDevice = { status: 'granted', canAsk: true };
const mockRead = jest.fn(async (): Promise<{ lat: number; lng: number } | null> => null);

let mockDrag: (lat: number, lng: number) => void = () => undefined;
jest.mock('@/features/map/MapSurface', () => ({
  MapSurface: ({ onMoveEnd }: { onMoveEnd: (event: object) => void }) => {
    mockDrag = (lat, lng) => onMoveEnd({ lat, lng, zoom: 16, byGesture: true });
    return null;
  },
}));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: mockDevice.status,
    canAskAgain: mockDevice.canAsk,
    getCanAskAgain: () => mockDevice.canAsk,
    position: null,
    accuracy: null,
    getAccuracy: () => 10,
    request: mockRead,
    refresh: mockRead,
  }),
  usePlaceSearch: () => ({ data: undefined, isFetching: false }),
}));

/** MM-18: the step went on "searching for a GPS signal" for good. */
describe('LocationStep without a position', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRead.mockResolvedValue(null);
    Object.assign(mockDevice, { status: 'granted', canAsk: true });
    useShareDraftStore.getState().reset();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('says that none came and what to do instead', async () => {
    const said = listenOnIos();
    renderWithProviders(<LocationStep />);
    // AY-16: that it searches is on the page from the start, what comes of it is news.
    expect(said()).toEqual([]);
    expect(await screen.findByText(tr['share.gps.unavailable'])).toBeOnTheScreen();
    expect(screen.getByText(tr['share.gps.byHand'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['share.gps.searching'])).toBeNull();
    expect(said()).toEqual([tr['share.gps.unavailable']]);
  });

  it('says so while the phone goes on searching, and still takes a late fix', async () => {
    jest.useFakeTimers();
    let answer: (fix: { lat: number; lng: number }) => void = () => undefined;
    mockRead.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderWithProviders(<LocationStep />);
    expect(screen.getByText(tr['share.gps.searching'])).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(15_000));
    expect(screen.getByText(tr['share.gps.unavailable'])).toBeOnTheScreen();
    await act(async () => answer({ lat: 38.4, lng: 27.1 }));
    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.4, longitude: 27.1 });
    expect(screen.queryByText(tr['share.gps.unavailable'])).toBeNull();
  });

  // The text asks to choose by hand, so what was chosen by hand must stay.
  it.each(['the pin was moved by hand', 'the step was left'])('drops a late fix when %s', async (what) => {
    renderWithProviders(<LocationStep />);
    await act(async () => undefined);
    let answer: (fix: { lat: number; lng: number }) => void = () => undefined;
    mockRead.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    act(() => mockDrag(38.5, 27.2));
    fireEvent.press(screen.getByText(tr['share.location.useMyLocation']));
    if (what === 'the step was left') screen.unmount();
    else act(() => mockDrag(38.6, 27.3));
    const chosen = useShareDraftStore.getState().location;
    await act(async () => answer({ lat: 38.4, lng: 27.1 }));
    expect(chosen).not.toBeNull();
    expect(useShareDraftStore.getState().location).toEqual(chosen);
  });

  it('does not look twice when the permission given for the first search changes the status', async () => {
    mockDevice.status = 'unknown';
    let answer: (fix: { lat: number; lng: number }) => void = () => undefined;
    mockRead.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const view = renderWithProviders(<LocationStep />);
    mockDevice.status = 'granted';
    view.rerender(<LocationStep />);
    await act(async () => answer({ lat: 38.4, lng: 27.1 }));
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.4, longitude: 27.1 });
    expect(screen.queryByText(tr['share.gps.unavailable'])).toBeNull();
  });

  it('counts the wait from the permission on, not from its dialog', async () => {
    jest.useFakeTimers();
    mockDevice.status = 'unknown';
    mockRead.mockReturnValue(new Promise(() => undefined));
    const view = renderWithProviders(<LocationStep />);
    await act(async () => jest.advanceTimersByTime(12_000));
    mockDevice.status = 'granted';
    view.rerender(<LocationStep />);
    expect(screen.getByText(tr['share.gps.searching'])).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(12_000));
    expect(screen.getByText(tr['share.gps.unavailable'])).toBeOnTheScreen();
  });

  it('names the missing permission', async () => {
    mockDevice.status = 'denied';
    renderWithProviders(<LocationStep />);
    expect(await screen.findByText(tr['map.permission.blockedTitle'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['share.gps.searching'])).toBeNull();
  });

  it('leads to the settings from "Konumuma git" when asking is no longer possible', async () => {
    Object.assign(mockDevice, { status: 'denied', canAsk: false });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderWithProviders(<LocationStep />);
    await act(async () => undefined);
    // Not by itself when the step opens.
    expect(alert).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(screen.getByText(tr['share.location.useMyLocation']));
    });
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('keeps the pin and says why it did not move', async () => {
    renderWithProviders(<LocationStep />);
    await act(async () => undefined);
    act(() => useShareDraftStore.getState().setLocation({ latitude: 38.5, longitude: 27.2 }, { manual: true }));
    await act(async () => {
      fireEvent.press(screen.getByText(tr['share.location.useMyLocation']));
    });
    expect(screen.getByText(tr['share.location.manualEdited'])).toBeOnTheScreen();
    expect(screen.getByText(tr['share.gps.unavailable'])).toBeOnTheScreen();
  });
});
