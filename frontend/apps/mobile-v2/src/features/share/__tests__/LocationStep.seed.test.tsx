import { StyleSheet } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { removeJson, writeJson } from '@/services/jsonStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

type Fix = { lat: number; lng: number } | null;

const mockDevice: {
  accuracy: number | null;
  pending: ((fix: Fix) => void)[];
  onMoveEnd?: (event: { lat: number; lng: number; byGesture: boolean }) => void;
} = { accuracy: 12, pending: [] };

jest.mock('@/features/map/MapSurface', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const MapSurface = React.forwardRef(
    (props: { onMoveEnd: (event: { lat: number; lng: number; byGesture: boolean }) => void }, ref: import('react').Ref<unknown>) => {
      React.useImperativeHandle(ref, () => ({ jumpTo: jest.fn(), flyTo: jest.fn() }));
      mockDevice.onMoveEnd = props.onMoveEnd;
      return null;
    },
  );
  MapSurface.displayName = 'MapSurface';
  return { MapSurface };
});
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => {
    const nextFix = () => new Promise<Fix>((resolve) => mockDevice.pending.push(resolve));
    return {
      status: 'granted',
      canAskAgain: true,
      getCanAskAgain: () => true,
      position: null,
      accuracy: mockDevice.accuracy,
      getAccuracy: () => mockDevice.accuracy,
      request: nextFix,
      refresh: nextFix,
    };
  },
  usePlaceSearch: (query: string) =>
    query.length >= 3
      ? { data: [{ id: 'p1', primary: 'Synthetic Gar', secondary: 'North Quarter', lat: 38.5, lng: 27.5 }] }
      : { data: undefined },
}));

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

const GPS_FIX = { lat: 38.4, lng: 27.1 };

describe('LocationStep when the first GPS fix arrives late', () => {
  beforeEach(() => {
    mockDevice.pending = [];
    mockDevice.accuracy = 12;
    useShareDraftStore.getState().reset();
  });

  afterEach(() => removeJson('locale'));

  // MM-4: the tip of the drawn pin is 22/24 down its icon; the stored point is the map's centre.
  it('draws the tip of the pin on the point that is stored', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    const wrap = StyleSheet.flatten(screen.getByTestId('share-center-pin', { includeHiddenElements: true }).props.style);
    const icon = screen.getByTestId('share-center-pin-icon', { includeHiddenElements: true });
    const size = icon.props.size as number;
    // A margin on the icon would move it off the middle that the sum below starts from.
    expect(icon.props.style).toBeUndefined();
    const tipBelowCentre = size * (22 / 24 - 1 / 2) - ((wrap.bottom as number) - (wrap.top as number)) / 2;
    expect(Math.abs(tipBelowCentre)).toBeLessThanOrEqual(1);
  });

  it('keeps a pin the user dragged before the fix', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    act(() => mockDevice.onMoveEnd?.({ lat: 38.6, lng: 27.6, byGesture: true }));
    await act(async () => mockDevice.pending[0]?.(GPS_FIX));
    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.6, longitude: 27.6 });
    expect(screen.getByText('Pin elle düzeltildi')).toBeTruthy();
  });

  it('keeps an address the user picked before the fix', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));
    await act(async () => mockDevice.pending[0]?.(GPS_FIX));
    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.5, longitude: 27.5 });
    expect(screen.getByText('Pin seçtiğiniz adrese taşındı')).toBeTruthy();
  });

  it('places the pin at the fix when the user did nothing before it', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    await act(async () => mockDevice.pending[0]?.(GPS_FIX));
    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.4, longitude: 27.1 });
    expect(screen.getByText('Konum hassasiyeti iyi (±12 m)')).toBeTruthy();
  });

  it('still says the pin follows the picked address after leaving the step and coming back', async () => {
    const first = renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));
    first.unmount();
    renderWithProviders(<LocationStep />);
    await flush();
    expect(screen.getByText('Pin seçtiğiniz adrese taşındı')).toBeTruthy();
  });

  it.each([
    ['tr', 'Ayrıldığınız park yeri', 'Pin elle düzeltildi'],
    ['en', 'The spot you just left', 'Pin adjusted manually'],
  ])('says that the pin stands on the place just left, until it is moved (%s)', async (locale, words, moved) => {
    await writeJson('locale', locale);
    useShareDraftStore.getState().setLocation({ latitude: 38.41, longitude: 27.12 }, { source: 'just-left' });
    renderWithProviders(<LocationStep />);
    await flush();
    expect(await screen.findByText(words)).toBeTruthy();
    // No position is asked for: the driver may stand somewhere else by now.
    expect(mockDevice.pending).toHaveLength(0);

    act(() => mockDevice.onMoveEnd?.({ lat: 38.4102, lng: 27.1201, byGesture: true }));
    expect(screen.getByText(moved)).toBeTruthy();
    expect(useShareDraftStore.getState().manualLocationEdited).toBe(true);
  });

  it('shows the accuracy again after "Konumuma git" when it did not change', async () => {
    useShareDraftStore.getState().setLocation({ latitude: 38.41, longitude: 27.12 }, { source: 'gps', accuracy: 30 });
    renderWithProviders(<LocationStep />);
    await flush();
    expect(screen.getByText('Konum hassasiyeti iyi (±30 m)')).toBeTruthy();
    fireEvent.press(screen.getByText('Konumuma git'));
    await act(async () => mockDevice.pending[mockDevice.pending.length - 1]?.(GPS_FIX));
    expect(screen.getByText('Konum hassasiyeti iyi (±12 m)')).toBeTruthy();
  });

  it('shows the accuracy the seeding fix came with, not the one from before it', async () => {
    mockDevice.accuracy = null;
    renderWithProviders(<LocationStep />);
    await flush();
    mockDevice.accuracy = 80;
    await act(async () => mockDevice.pending[0]?.(GPS_FIX));
    expect(screen.getByText('Konum hassasiyeti düşük (±80 m)')).toBeTruthy();
  });

  it('keeps the accuracy of the fix that placed the pin when a later one is better or worse', async () => {
    const view = renderWithProviders(<LocationStep />);
    await flush();
    await act(async () => mockDevice.pending[0]?.(GPS_FIX));
    expect(screen.getByText('Konum hassasiyeti iyi (±12 m)')).toBeTruthy();
    // Back in the app the position is read again; the pin stays where it is.
    mockDevice.accuracy = 90;
    view.rerender(<LocationStep />);
    await flush();
    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.4, longitude: 27.1 });
    expect(screen.getByText('Konum hassasiyeti iyi (±12 m)')).toBeTruthy();
  });
});
