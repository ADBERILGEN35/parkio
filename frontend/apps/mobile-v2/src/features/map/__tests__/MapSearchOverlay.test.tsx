import { BackHandler } from 'react-native';
import { act, fireEvent } from '@testing-library/react-native';
import type { GeocodeResult } from '@parkio/types';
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

/** CT-4: the server refuses more than 256 characters, and the panel then said that the search cannot run. */
it('takes no more characters than the server searches for', () => {
  mockPlaceSearch.mockReturnValue(search({}));
  const { getByLabelText } = renderOverlay();
  expect(getByLabelText('Nereye park edeceksiniz?').props.maxLength).toBe(256);
});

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
    expect(queryByText('Yazımı kontrol edin.')).toBeNull();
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

  it('says nothing was found for an empty answer and lets the user ask again', () => {
    // The server also answers an empty list while its place provider is down.
    const refetch = jest.fn();
    mockPlaceSearch.mockReturnValue(search({ data: [], refetch }));
    const { getByText } = renderOverlay();
    expect(getByText('Sonuç bulunamadı')).toBeTruthy();
    // DQ-9: one wrong letter ("Alsncak") finds nothing.
    expect(getByText('Yazımı kontrol edin.')).toBeTruthy();
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe('MapSearchOverlay panel and chosen place', () => {
  afterEach(() => jest.restoreAllMocks());

  const place: GeocodeResult = {
    id: 'place-1',
    displayName: 'Kordon, İzmir',
    primary: 'Kordon',
    secondary: 'İzmir',
    lat: 38.43,
    lng: 27.14,
  };

  it('closes the open panel with Android Back instead of leaving the screen', () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
    mockPlaceSearch.mockReturnValue(search({ data: [place] }));
    const { queryByText } = renderOverlay();
    expect(queryByText('Kordon')).toBeTruthy();

    let handled: boolean | null | undefined;
    act(() => {
      handled = handlers.at(-1)?.();
    });

    expect(handled).toBe(true);
    expect(queryByText('Kordon')).toBeNull();
    expect(handlers).toHaveLength(0);
  });

  it('reports the space its open panel takes, and none once it closes', () => {
    mockPlaceSearch.mockReturnValue(search({ data: [place] }));
    const onPanelSpaceChange = jest.fn();
    const view = renderWithProviders(
      <MapSearchOverlay
        radiusChip={null}
        showSearchArea={false}
        onSearchArea={jest.fn()}
        onLocate={jest.fn()}
        onPickPlace={jest.fn()}
        onPanelSpaceChange={onPanelSpaceChange}
      />,
    );
    fireEvent(view.getByLabelText('Nereye park edeceksiniz?'), 'focus');
    fireEvent(view.getByTestId('map-search-panel'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 300 } },
    });
    expect(onPanelSpaceChange).toHaveBeenLastCalledWith(308);

    fireEvent.press(view.getByLabelText('Kapat'));
    expect(onPanelSpaceChange).toHaveBeenLastCalledWith(0);
  });

  it('names the chosen place in the box and clears it on request', () => {
    mockPlaceSearch.mockReturnValue(search({}));
    const onClearPlace = jest.fn();
    const { getByLabelText } = renderWithProviders(
      <MapSearchOverlay
        radiusChip={null}
        showSearchArea={false}
        onSearchArea={jest.fn()}
        onLocate={jest.fn()}
        onPickPlace={jest.fn()}
        selectedPlace={place}
        onClearPlace={onClearPlace}
      />,
    );

    expect(getByLabelText('Nereye park edeceksiniz?').props.value).toBe('Kordon');
    fireEvent.press(getByLabelText('Seçilen yeri temizle'));
    expect(onClearPlace).toHaveBeenCalledTimes(1);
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

  it('does not repeat the name on the line under it', () => {
    mockPlaceSearch.mockReturnValue(
      search({
        data: [{ id: 'p1', primary: 'Alsancak Mahallesi', secondary: 'Alsancak Mahallesi, İzmir', lat: 38.43, lng: 27.14 }],
      }),
    );
    const { getByText, queryByText, getByLabelText } = renderOverlay();
    expect(getByText('İzmir')).toBeTruthy();
    expect(queryByText('Alsancak Mahallesi, İzmir')).toBeNull();
    expect(getByLabelText('Alsancak Mahallesi, İzmir')).toBeTruthy();
  });

  // DQ-5: the server puts car parks of its own first; their name does not always say what they are.
  it('says of a car park among the results that it is one', () => {
    mockPlaceSearch.mockReturnValue(
      search({
        data: [
          { id: 'car-park:1', primary: 'Bostanlı Katlı', secondary: 'İzmir', lat: 38.4582, lng: 27.0998, kind: 'CAR_PARK' },
          { id: 'p1', primary: 'Bostanlı', secondary: 'Karşıyaka, İzmir', lat: 38.4599, lng: 27.0967 },
        ],
      }),
    );
    const { getByText, getByLabelText } = renderOverlay();
    expect(getByText('Otopark · İzmir')).toBeTruthy();
    expect(getByLabelText('Bostanlı Katlı, Otopark · İzmir')).toBeTruthy();
    expect(getByLabelText('Bostanlı, Karşıyaka, İzmir')).toBeTruthy();
  });

  // VM-N3: the provider sent "Alsancak Gar" five times, two neighbourhoods alternating.
  it('shows a place the provider sent several times once', () => {
    const gar = (id: string, secondary: string, lat: number) => ({
      id,
      primary: 'Alsancak Gar',
      secondary,
      displayName: `Alsancak Gar, ${secondary}`,
      lat,
      lng: 27.1428,
    });
    mockPlaceSearch.mockReturnValue(
      search({
        data: [
          gar('g1', 'Mimar Sinan Mahallesi, İzmir', 38.4385),
          gar('g2', 'Alsancak Mahallesi, İzmir', 38.4387),
          gar('g3', 'Mimar Sinan Mahallesi, İzmir', 38.4386),
          gar('g4', 'Alsancak Mahallesi, İzmir', 38.4388),
          gar('g5', 'Mimar Sinan Mahallesi, İzmir', 38.4385),
        ],
      }),
    );
    const { getAllByText, getByLabelText } = renderOverlay();
    expect(getAllByText('Alsancak Gar')).toHaveLength(2);
    expect(getByLabelText('Alsancak Gar, Mimar Sinan Mahallesi, İzmir')).toBeTruthy();
    expect(getByLabelText('Alsancak Gar, Alsancak Mahallesi, İzmir')).toBeTruthy();
  });
});
