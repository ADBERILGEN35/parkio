import { BackHandler } from 'react-native';
import { act, fireEvent } from '@testing-library/react-native';
import { ServerError } from '@parkio/api-client';
import type { GeocodeResult } from '@parkio/types';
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

  it('closes the open panel with Android Back instead of leaving the screen', () => {
    const handlers: Array<() => boolean | null | undefined> = [];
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
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('lets the user ask again after an empty answer', () => {
    const refetch = jest.fn();
    mockPublicSearch.mockReturnValue(search({ data: [], refetch }));
    const { input, getByText } = renderOverlay();
    fireEvent(input, 'focus');
    fireEvent.changeText(input, 'alsancak');

    expect(getByText('Yer bulunamadı')).toBeTruthy();
    fireEvent.press(getByText('Tekrar deneyin'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
