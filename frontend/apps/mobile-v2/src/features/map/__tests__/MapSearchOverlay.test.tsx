import { fireEvent } from '@testing-library/react-native';
import { NetworkError, RateLimitError, ServerError } from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPlaceSearch = jest.fn();

jest.mock('@/features/map/hooks', () => ({
  usePlaceSearch: (...args: unknown[]) => mockPlaceSearch(...args),
  useRecentSearches: () => ({ recent: [], push: jest.fn() }),
}));

import { MapSearchOverlay } from '../MapSearchOverlay';

const body = (code: string) => ({
  code,
  message: code,
  traceId: 'trace-test',
  timestamp: '2026-11-30T10:00:00Z',
});

function search(overrides: Record<string, unknown>) {
  return {
    data: undefined,
    isError: false,
    error: null,
    isFetching: false,
    fetchStatus: 'idle',
    refetch: jest.fn(),
    ...overrides,
  };
}

function renderOverlay() {
  const view = renderWithProviders(
    <MapSearchOverlay
      radiusChip={null}
      onRadiusChipPress={jest.fn()}
      showSearchArea={false}
      onSearchArea={jest.fn()}
      onLocate={jest.fn()}
      onPickPlace={jest.fn()}
    />,
  );
  const input = view.getByLabelText('Nereye park edeceksiniz?');
  fireEvent(input, 'focus');
  fireEvent.changeText(input, 'Konak');
  return view;
}

/** #683 (MAP-10): a 429, a 503 or being offline used to read "Sonuç bulunamadı". */
describe('MapSearchOverlay search states', () => {
  beforeEach(() => mockPlaceSearch.mockReset());

  it('says a rate-limited search should wait, and offers a retry', () => {
    const refetch = jest.fn();
    mockPlaceSearch.mockReturnValue(
      search({ isError: true, error: new RateLimitError(body('RATE_LIMITED')), refetch }),
    );
    const { getByText, queryByText } = renderOverlay();
    expect(getByText('Çok fazla istek gönderildi. Biraz bekleyip tekrar deneyin.')).toBeTruthy();
    expect(queryByText('Sonuç bulunamadı')).toBeNull();
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says the search failed on a server error', () => {
    mockPlaceSearch.mockReturnValue(
      search({ isError: true, error: new ServerError(503, body('SERVICE_UNAVAILABLE')) }),
    );
    const { getByText, queryByText } = renderOverlay();
    expect(getByText('Arama şu anda yapılamıyor.')).toBeTruthy();
    expect(getByText('Tekrar deneyin')).toBeTruthy();
    expect(queryByText('Sonuç bulunamadı')).toBeNull();
  });

  it('says the device is offline when the server cannot be reached', () => {
    mockPlaceSearch.mockReturnValue(search({ isError: true, error: new NetworkError() }));
    const { getByText } = renderOverlay();
    expect(getByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
  });

  it('says the device is offline while the search waits for a connection', () => {
    mockPlaceSearch.mockReturnValue(search({ fetchStatus: 'paused' }));
    const { getByText } = renderOverlay();
    expect(getByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
  });

  it('still says nothing was found for a successful empty answer', () => {
    mockPlaceSearch.mockReturnValue(search({ data: [] }));
    const { getByText, queryByText } = renderOverlay();
    expect(getByText('Sonuç bulunamadı')).toBeTruthy();
    expect(queryByText('Tekrar deneyin')).toBeNull();
  });
});

describe('MapSearchOverlay place results for screen readers', () => {
  it('names each result with its district line, so equal names can be told apart', () => {
    mockPlaceSearch.mockReturnValue(
      search({
        data: [
          { id: 'p1', primary: 'Atatürk Caddesi', secondary: 'Konak, İzmir', lat: 38.42, lng: 27.13 },
          { id: 'p2', primary: 'Atatürk Caddesi', secondary: 'Bornova, İzmir', lat: 38.46, lng: 27.22 },
        ],
      }),
    );
    const { getByLabelText } = renderOverlay();
    expect(getByLabelText('Atatürk Caddesi, Konak, İzmir')).toBeTruthy();
    expect(getByLabelText('Atatürk Caddesi, Bornova, İzmir')).toBeTruthy();
  });
});
