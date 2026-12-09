import { act, fireEvent, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { LocationStep } from '../steps/LocationStep';

const mockPlaces = {
  data: [
    { id: 'p1', primary: 'Synthetic Gar', secondary: 'North Quarter', lat: 38.43, lng: 27.14 },
    { id: 'p2', primary: 'Synthetic Gar', secondary: 'North Quarter', lat: 38.431, lng: 27.141 },
    { id: 'p3', primary: 'Synthetic Gar', secondary: 'South Quarter', lat: 38.42, lng: 27.13 },
  ],
  isFetching: false,
};

jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    accuracy: null,
    request: jest.fn(async () => ({ lat: 38.4, lng: 27.1 })),
    refresh: jest.fn(async () => ({ lat: 38.4, lng: 27.1 })),
  }),
  usePlaceSearch: (query: string) => (query.length >= 3 ? mockPlaces : { data: undefined }),
}));

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

describe('LocationStep address search', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setLocation({ latitude: 38.41, longitude: 27.12 });
    useShareDraftStore.getState().setGpsAccuracy(7);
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

  it('says the pin follows the picked address, and the GPS again after "Konumuma git"', async () => {
    renderWithProviders(<LocationStep />);
    await flush();
    fireEvent.changeText(screen.getByPlaceholderText('Cadde, mahalle veya yer adı'), 'Synthetic');
    fireEvent.press(screen.getAllByLabelText('Synthetic Gar')[0]);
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
});
