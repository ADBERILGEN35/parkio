import { BackHandler } from 'react-native';
import { act, fireEvent } from '@testing-library/react-native';
import { NetworkError, ServerError } from '@parkio/api-client';
import type { GeocodeResult } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPublicSearch = jest.fn();

jest.mock('@/features/public-explore/usePublicPlaceSearch', () => ({
  usePublicPlaceSearch: (...args: unknown[]) => mockPublicSearch(...args),
}));

import { PublicMapSearchOverlay } from '../PublicMapSearchOverlay';

const destination: GeocodeResult = {
  id: 'place-alsancak',
  displayName: 'Alsancak, İzmir',
  primary: 'Alsancak',
  secondary: 'İzmir',
  lat: 38.437,
  lng: 27.143,
};

function search(overrides: Record<string, unknown>) {
  return { data: undefined, isError: false, error: null, isFetching: false, refetch: jest.fn(), ...overrides };
}

function renderOverlay(selectedDestination: GeocodeResult | null = null) {
  const onClearDestination = jest.fn();
  const view = renderWithProviders(
    <PublicMapSearchOverlay
      selectedDestination={selectedDestination}
      onPickPlace={jest.fn()}
      onClearDestination={onClearDestination}
      onLocate={jest.fn()}
    />,
  );
  const input = view.getByLabelText('Nereye gideceksiniz?');
  return { ...view, input, onClearDestination };
}

describe('PublicMapSearchOverlay', () => {
  beforeEach(() => mockPublicSearch.mockReturnValue(search({})));
  afterEach(() => jest.restoreAllMocks());

  // CT-4
  it('takes no more characters than the server searches for', () => {
    const { input } = renderOverlay();
    expect(input.props.maxLength).toBe(256);
  });

  it('closes the panel and keeps the chosen destination', () => {
    const { input, getByLabelText, onClearDestination } = renderOverlay(destination);
    fireEvent(input, 'focus');
    // The destination is not typed into the box again (that would start a new search).
    expect(input.props.value).toBe('');

    fireEvent.press(getByLabelText('Kapat'));

    expect(onClearDestination).not.toHaveBeenCalled();
    expect(getByLabelText('Nereye gideceksiniz?').props.value).toBe('Alsancak');
    fireEvent.press(getByLabelText('Hedefi temizle'));
    expect(onClearDestination).toHaveBeenCalledTimes(1);
  });

  it('shows that it searches from the first moment, before the request goes out', () => {
    mockPublicSearch.mockReturnValue(search({ fetchStatus: 'idle' }));
    const { input, getByTestId, queryByText } = renderOverlay();
    fireEvent(input, 'focus');
    fireEvent.changeText(input, 'Alsancak');
    expect(getByTestId('public-search-loading')).toBeTruthy();
    expect(queryByText(tr['publicExplore.search.noResults'])).toBeNull();
  });

  // M-D7
  it.each([
    ['holds the search back', { fetchStatus: 'paused' }],
    ['could not send it', { isError: true, error: new NetworkError(), fetchStatus: 'idle' }],
  ])('says that the phone is offline when it %s, not that nothing was found', (_how, state) => {
    mockPublicSearch.mockReturnValue(search(state));
    const { input, getByText, queryByText } = renderOverlay();
    fireEvent(input, 'focus');
    fireEvent.changeText(input, 'Alsancak');
    expect(getByText(tr['map.state.offline'])).toBeTruthy();
    expect(queryByText(tr['publicExplore.search.noResults'])).toBeNull();
    expect(getByText(tr['map.state.retry'])).toBeTruthy();
  });

  it('closes the open panel with Android Back instead of leaving the screen', () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
    const { input, queryByLabelText, onClearDestination } = renderOverlay(destination);
    fireEvent(input, 'focus');
    expect(queryByLabelText('Kapat')).toBeTruthy();

    let handled: boolean | null | undefined;
    act(() => {
      handled = handlers.at(-1)?.();
    });

    expect(handled).toBe(true);
    expect(queryByLabelText('Kapat')).toBeNull();
    expect(onClearDestination).not.toHaveBeenCalled();
  });

  it('offers a retry when the search failed', () => {
    const refetch = jest.fn();
    mockPublicSearch.mockReturnValue(
      search({
        isError: true,
        error: new ServerError(503, {
          code: 'SERVICE_UNAVAILABLE',
          message: 'down',
          traceId: 'trace-test',
          timestamp: '2026-11-30T10:00:00Z',
        }),
        refetch,
      }),
    );
    const { input, getByText, queryByText } = renderOverlay();
    fireEvent(input, 'focus');
    fireEvent.changeText(input, 'alsancak');

    expect(queryByText('Yer bulunamadı')).toBeNull();
    expect(queryByText('Yazımı kontrol edin.')).toBeNull();
    fireEvent.press(getByText('Tekrar dene'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says when only the car parks were searched, and lets the user ask again', () => {
    const refetch = jest.fn();
    const shown = 'Adres araması şu an yanıt vermiyor. Yalnızca bilinen otoparklar gösteriliyor.';
    mockPublicSearch.mockReturnValue(search({ data: [destination], onlyCarParks: true, refetch }));
    const { input, getByText, queryByText } = renderOverlay();
    fireEvent(input, 'focus');
    fireEvent.changeText(input, 'alsancak');
    expect(getByText(shown)).toBeOnTheScreen();
    expect(getByText('Alsancak')).toBeOnTheScreen();
    fireEvent.press(getByText('Tekrar dene'));
    expect(refetch).toHaveBeenCalledTimes(1);

    mockPublicSearch.mockReturnValue(
      search({ data: [destination], onlyCarParks: true, isFetching: true }),
    );
    fireEvent.changeText(input, 'alsanca');
    expect(queryByText(shown)).toBeNull();
  });

  it('lets the user ask again after an empty answer', () => {
    const refetch = jest.fn();
    mockPublicSearch.mockReturnValue(search({ data: [], refetch }));
    const { input, getByText } = renderOverlay();
    fireEvent(input, 'focus');
    fireEvent.changeText(input, 'alsancak');

    expect(getByText('Yer bulunamadı')).toBeTruthy();
    // DQ-9
    expect(getByText('Yazımı kontrol edin.')).toBeTruthy();
    fireEvent.press(getByText('Tekrar dene'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
