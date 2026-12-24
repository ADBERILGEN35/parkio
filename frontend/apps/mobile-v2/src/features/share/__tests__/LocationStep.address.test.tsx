import { act, fireEvent, screen } from '@testing-library/react-native';
import { toParkioError } from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

const mockPlaces = {
  data: [
    { id: 'p1', primary: 'Synthetic Gar', secondary: 'North Quarter', lat: 38.43, lng: 27.14 },
    { id: 'p2', primary: 'Synthetic Gar', secondary: 'North Quarter', lat: 38.431, lng: 27.141 },
    { id: 'p3', primary: 'Synthetic Gar', secondary: 'South Quarter', lat: 38.42, lng: 27.13 },
    { id: 'p4', primary: 'Synthetic Gar', secondary: 'Merkez', province: 'Manisa', lat: 38.61, lng: 27.43 },
    { id: 'p5', primary: 'Synthetic Gar', secondary: 'Merkez', province: 'Balıkesir', lat: 39.65, lng: 27.88 },
  ],
  isFetching: false,
};

/** What the search answers for a text of three letters or more. */
let mockAnswer: Record<string, unknown> = mockPlaces;

const mockMap: { onMoveEnd?: (event: { lat: number; lng: number; byGesture?: boolean }) => void } = {};
jest.mock('@/features/map/MapSurface', () => ({
  MapSurface: (props: { onMoveEnd?: (event: { lat: number; lng: number; byGesture?: boolean }) => void }) => {
    mockMap.onMoveEnd = props.onMoveEnd;
    return null;
  },
}));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    accuracy: null,
    getAccuracy: () => null,
    request: jest.fn(async () => ({ lat: 38.4, lng: 27.1 })),
    refresh: jest.fn(async () => ({ lat: 38.4, lng: 27.1 })),
  }),
  usePlaceSearch: (query: string) => (query.length >= 3 ? mockAnswer : { data: undefined }),
}));

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

describe('LocationStep address search', () => {
  beforeEach(() => {
    mockAnswer = mockPlaces;
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setLocation({ latitude: 38.41, longitude: 27.12 }, { source: 'gps', accuracy: 7 });
  });

  it('asks the wizard to keep the field and its suggestions above the keyboard', async () => {
    const reveal = jest.fn();
    renderWithProviders(<LocationStep onRevealAddress={reveal} />);
    await flush();
    fireEvent(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'focus');
    expect(reveal).toHaveBeenCalled();
    reveal.mockClear();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    expect(reveal).toHaveBeenCalled();
  });

  it('lists a place that the provider returns twice only once', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    expect(screen.getAllByText('North Quarter')).toHaveLength(1);
    expect(screen.getAllByText('South Quarter')).toHaveLength(1);
  });

  it('tells the same name in two provinces apart, and stores the province with the address', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    expect(screen.getByText('Merkez, Manisa')).toBeTruthy();
    // Heard apart as well as seen apart.
    expect(screen.getByLabelText('Synthetic Gar, Merkez, Manisa')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Synthetic Gar, Merkez, Balıkesir'));
    expect(useShareDraftStore.getState().addressText).toBe('Synthetic Gar, Merkez, Balıkesir');
  });

  it('says the pin follows the picked address, and the GPS again after "Konumuma git"', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));
    expect(screen.getByText('Pin seçtiğiniz adrese taşındı')).toBeTruthy();
    expect(screen.queryByText('Pin elle düzeltildi')).toBeNull();

    fireEvent.press(screen.getByText('Konumuma git'));
    await flush();
    expect(screen.queryByText('Pin seçtiğiniz adrese taşındı')).toBeNull();
    expect(screen.getByText(/Konum hassasiyeti|Konumunuz alındı/)).toBeTruthy();
  });

  it('keeps the accuracy of a stored pin when the step opens again', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    expect(screen.getByText('Konum hassasiyeti iyi (±7 m)')).toBeTruthy();
  });

  it('clears a picked address when "Konumuma git" moves the pin away from it', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));
    expect(useShareDraftStore.getState().addressText).toBe('Synthetic Gar, North Quarter');

    fireEvent.press(screen.getByText('Konumuma git'));
    await flush();

    expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.4, longitude: 27.1 });
    expect(useShareDraftStore.getState().addressText).toBe('');
    expect(screen.getByPlaceholderText('Cadde, mahalle veya yer adı').props.value).toBe('');
  });

  it('clears a picked address when the pin is dragged away from it', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));

    act(() => mockMap.onMoveEnd?.({ lat: 38.4192, lng: 27.1287, byGesture: true }));

    expect(useShareDraftStore.getState().addressText).toBe('');
  });

  it('keeps a picked address when the pin is only nudged to the exact entrance', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));

    act(() => mockMap.onMoveEnd?.({ lat: 38.4302, lng: 27.1401, byGesture: true }));

    expect(useShareDraftStore.getState().addressText).toBe('Synthetic Gar, North Quarter');
  });

  it('keeps an address the user typed when the pin moves', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Kapının önü');

    act(() => mockMap.onMoveEnd?.({ lat: 38.45, lng: 27.15, byGesture: true }));
    fireEvent.press(screen.getByText('Konumuma git'));
    await flush();

    expect(useShareDraftStore.getState().addressText).toBe('Kapının önü');
  });

  // AY-17: "the pin follows" was not true for words that are only typed.
  describe('typed words without a pick', () => {
    const typed = 'Örnek Caddesi';
    const NOT_MOVED = /^Pin yazdığınız adrese taşınmadı/;

    it('says that the pin has not moved, until a suggestion is picked', async () => {
      renderWithProviders(<LocationStep />);
      await flush();
      const field = screen.getByPlaceholderText('Cadde, mahalle veya yer adı');
      expect(screen.getByText('Adres yazın ve çıkan önerilerden birini seçin; pin oraya taşınır.')).toBeOnTheScreen();
      expect(screen.queryByText(NOT_MOVED)).toBeNull();

      fireEvent.changeText(field, typed);
      expect(screen.getByText(NOT_MOVED)).toBeOnTheScreen();
      expect(useShareDraftStore.getState().location).toEqual({ latitude: 38.41, longitude: 27.12 });

      fireEvent.press(screen.getByLabelText('Synthetic Gar, North Quarter'));
      expect(screen.queryByText(NOT_MOVED)).toBeNull();
    });

    it('still says it when the step opens again with the same words', async () => {
      useShareDraftStore.getState().setAddressText(typed);
      renderWithProviders(<LocationStep />);
      await flush();
      expect(screen.getByText(NOT_MOVED)).toBeOnTheScreen();
    });

    it('says when only the car parks were searched', async () => {
      const shown = 'Adres araması şu an yanıt vermiyor. Yalnızca bilinen otoparklar gösteriliyor.';
      mockAnswer = { ...mockPlaces, onlyCarParks: true };
      renderWithProviders(<LocationStep />);
      await flush();
      const field = screen.getByPlaceholderText('Cadde, mahalle veya yer adı');
      expect(screen.queryByText(shown)).toBeNull();
      fireEvent.changeText(field, typed);
      expect(screen.getByText(shown)).toBeOnTheScreen();
      expect(screen.getByLabelText('Synthetic Gar, North Quarter')).toBeOnTheScreen();
    });

    it('says that no address was found', async () => {
      mockAnswer = { data: [], isFetching: false };
      renderWithProviders(<LocationStep />);
      await flush();
      fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), typed);
      expect(screen.getByText('Adres bulunamadı; pini haritada siz yerleştirin.')).toBeOnTheScreen();
    });

    it('says that the search failed', async () => {
      const error = toParkioError(503, undefined);
      mockAnswer = { data: undefined, isError: true, error, fetchStatus: 'idle', isFetching: false };
      renderWithProviders(<LocationStep />);
      await flush();
      fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), typed);
      expect(screen.getByText(/^Arama şu anda yapılamıyor\./)).toBeOnTheScreen();
      expect(screen.queryByText(/^Adres bulunamadı/)).toBeNull();
    });
  });
});
