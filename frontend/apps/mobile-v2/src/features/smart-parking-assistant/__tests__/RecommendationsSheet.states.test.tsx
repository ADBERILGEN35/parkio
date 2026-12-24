import type { ReactNode } from 'react';
import { BackHandler } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import type { ParkingCandidate, RecommendationResponse } from '@parkio/types';
import type { UseQueryResult } from '@tanstack/react-query';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';

const mockSheetChange: { current?: (index: number) => void } = {};
const mockSnapToIndex = jest.fn();

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(function BottomSheetDouble(
      { children, onChange }: { children: ReactNode; onChange?: (index: number) => void },
      ref: unknown,
    ) {
      mockSheetChange.current = onChange;
      ReactLocal.useImperativeHandle(ref, () => ({
        snapToIndex: mockSnapToIndex,
        close: jest.fn(),
      }));
      return <ReactNative.View>{children}</ReactNative.View>;
    }),
    BottomSheetFlatList: ({
      data,
      renderItem,
    }: {
      data: unknown[];
      renderItem: (info: { item: unknown; index: number }) => ReactNode;
    }) => <ReactNative.View>{data.map((item, index) => renderItem({ item, index }))}</ReactNative.View>,
  };
});

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: jest.fn() }),
}));

jest.mock('@/features/parking/useParkHereAtTarget', () => ({
  useParkHereAtTarget: () => ({ phase: 'idle', busy: false, start: jest.fn(), reset: jest.fn() }),
}));

import { RecommendationsSheet } from '../RecommendationsSheet';

const destination = { label: 'Konak', latitude: 38.42, longitude: 27.13, source: 'GEOCODING' } as const;

const candidate = {
  id: 'c1',
  channel: 'COMMUNITY_SPOT',
  refId: 'spot-1',
  title: 'Örnek sokak',
  latitude: 38.42,
  longitude: 27.13,
  distanceMeters: 220,
  baselineOrder: 0,
  availability: { kind: 'COMMUNITY', communityStatus: 'ACTIVE' },
  reasons: [],
} as ParkingCandidate;

function query(overrides: Record<string, unknown>) {
  return {
    data: undefined,
    isFetching: false,
    isError: false,
    isSuccess: false,
    dataUpdatedAt: Date.now(),
    refetch: jest.fn(),
    ...overrides,
  } as unknown as UseQueryResult<RecommendationResponse, Error>;
}

const answer = {
  destination,
  generatedAt: new Date().toISOString(),
  partial: false,
  inventoryStatus: 'COMPLETE',
  candidates: [candidate],
};

function renderSheet(
  recommendations: UseQueryResult<RecommendationResponse, Error>,
  onClearDestination = jest.fn(),
) {
  renderWithProviders(
    <RecommendationsSheet
      destination={destination}
      recommendations={recommendations}
      selectedCandidateId={null}
      onSelectCandidate={jest.fn()}
      onChangeDestination={jest.fn()}
      onClearDestination={onClearDestination}
    />,
  );
  return onClearDestination;
}

describe('RecommendationsSheet load states', () => {
  beforeEach(() => jest.clearAllMocks());

  /** PKREC-21 / MMAP-20 (b): a failed background refetch used to hide a list that is still valid. */
  it('keeps the list after a failed refetch and offers to refresh it', () => {
    const recommendations = query({ data: answer, isError: true, error: new Error('offline') });
    renderSheet(recommendations);
    expect(screen.getByTestId('recommendation-card-c1')).toBeTruthy();
    expect(screen.queryByText(tr['assistant.recommendError'])).toBeNull();
    expect(screen.getByText(tr['assistant.refreshFailed'])).toBeTruthy();
    fireEvent.press(screen.getByLabelText(tr['common.retry']));
    expect(recommendations.refetch).toHaveBeenCalledTimes(1);
  });

  // AY-16: one waited in silence, and the answer came without a word.
  it('says how many places there are once the answer is here, and not at every refresh', () => {
    const said = listenOnIos();
    const sheet = (recommendations: UseQueryResult<RecommendationResponse, Error>) => (
      <RecommendationsSheet
        destination={destination}
        recommendations={recommendations}
        selectedCandidateId={null}
        onSelectCandidate={jest.fn()}
        onChangeDestination={jest.fn()}
        onClearDestination={jest.fn()}
      />
    );
    const view = renderWithProviders(sheet(query({ isFetching: true })));
    expect(said()).toEqual(['Konak için park seçenekleri']);
    for (const isFetching of [false, true, false]) {
      view.rerender(sheet(query({ data: answer, isSuccess: true, isFetching })));
    }
    expect(said()).toEqual(['Konak için park seçenekleri', '1 seçenek']);
    jest.restoreAllMocks();
  });

  it('shows the error when there is no list at all', () => {
    renderSheet(query({ isError: true, error: new Error('offline') }));
    expect(screen.getByText(tr['assistant.recommendError'])).toBeTruthy();
    expect(screen.queryByTestId('recommendation-card-c1')).toBeNull();
  });
});

/** MMAP-20 (e): Android Back used to leave the app with the recommendations open. */
describe('RecommendationsSheet and Android Back', () => {
  const handlers: (() => boolean | null | undefined)[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    handlers.length = 0;
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('drops an expanded sheet to its peek, then closes the recommendations', () => {
    const onClear = renderSheet(query({ data: answer, isSuccess: true }));
    act(() => mockSheetChange.current?.(1));
    mockSnapToIndex.mockClear();

    let handled: boolean | null | undefined;
    act(() => {
      handled = handlers.at(-1)?.();
    });
    expect(handled).toBe(true);
    expect(mockSnapToIndex).toHaveBeenCalledWith(0);
    expect(onClear).not.toHaveBeenCalled();

    act(() => {
      handled = handlers.at(-1)?.();
    });
    expect(handled).toBe(true);
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
