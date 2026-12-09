import type { ReactNode } from 'react';
import type { ParkingCandidate, RecommendationResponse } from '@parkio/types';
import type { UseQueryResult } from '@tanstack/react-query';
import { renderWithProviders } from '@/test/renderWithProviders';

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(function BottomSheetDouble(
      { children }: { children: ReactNode },
      _ref: unknown,
    ) {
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

function candidateObserved(observedAtMs: number, id = 'c1', availableSpaces = 12): ParkingCandidate {
  return {
    id,
    channel: 'MUNICIPAL_FACILITY',
    refId: 'fac-1',
    title: 'Konak İZUM',
    latitude: 38.42,
    longitude: 27.13,
    distanceMeters: 220,
    baselineOrder: 0,
    availability: {
      kind: 'MUNICIPAL',
      freshness: 'LIVE',
      availableSpaces,
      capacityTotal: 80,
      observationTimestamp: new Date(observedAtMs).toISOString(),
    },
    sourceLabel: 'İZUM',
    reasons: [{ code: 'CLOSE_TO_DESTINATION' }, { code: 'LIVE_AVAILABILITY' }],
  } as ParkingCandidate;
}

function answer(candidates: ParkingCandidate[], rankingStatus?: RecommendationResponse['rankingStatus']) {
  const now = Date.now();
  return {
    data: {
      destination,
      generatedAt: new Date(now).toISOString(),
      partial: false,
      inventoryStatus: 'COMPLETE',
      candidates,
      ...(rankingStatus === undefined ? {} : { rankingStatus }),
    },
    isFetching: false,
    isError: false,
    isSuccess: true,
    dataUpdatedAt: now,
  } as unknown as UseQueryResult<RecommendationResponse, Error>;
}

function renderSheet(recommendations: UseQueryResult<RecommendationResponse, Error>) {
  return renderWithProviders(
    <RecommendationsSheet
      destination={destination}
      recommendations={recommendations}
      selectedCandidateId={null}
      onSelectCandidate={jest.fn()}
      onChangeDestination={jest.fn()}
      onClearDestination={jest.fn()}
    />,
  );
}

const twoCandidates = () => [candidateObserved(Date.now() - 60_000, 'c1'), candidateObserved(Date.now() - 60_000, 'c2')];

/** The first card is a recommendation only when the server says it ranked the list. */
describe('RecommendationsSheet ranking mark', () => {
  it('marks the first card when ranking was applied', () => {
    const { getByText, queryByText } = renderSheet(answer(twoCandidates(), 'APPLIED'));
    expect(getByText('Önerilen')).toBeOnTheScreen();
    expect(getByText('2. seçenek')).toBeOnTheScreen();
    expect(queryByText('1. seçenek')).not.toBeOnTheScreen();
  });

  it.each([['no ranking status', undefined], ['ranking off', 'DISABLED'], ['a fallback', 'FALLBACK']] as const)(
    'numbers every card without a mark for %s',
    (_name, rankingStatus) => {
      const { getByText, queryByText } = renderSheet(answer(twoCandidates(), rankingStatus));
      expect(getByText('1. seçenek')).toBeOnTheScreen();
      expect(queryByText('Önerilen')).not.toBeOnTheScreen();
    },
  );
});

describe('RecommendationsSheet full car park', () => {
  it('never marks a full car park as the recommendation', () => {
    const full = candidateObserved(Date.now() - 60_000, 'c1', 0);
    const { getByText, queryByText } = renderSheet(answer([full, candidateObserved(Date.now() - 60_000, 'c2')], 'APPLIED'));
    expect(getByText('Dolu')).toBeOnTheScreen();
    expect(getByText('1. seçenek')).toBeOnTheScreen();
    expect(queryByText('Önerilen')).not.toBeOnTheScreen();
  });

  it('says a car park whose live reading has no free place is full', () => {
    const { getByText } = renderSheet(answer([candidateObserved(Date.now() - 60_000, 'c1', 0)]));
    expect(getByText('Dolu')).toBeOnTheScreen();
  });

  it('does not call a car park full on an out-of-date reading', () => {
    const stale = candidateObserved(Date.now() - 60_000, 'c1', 0);
    stale.availability = { ...stale.availability!, freshness: 'STALE' };
    const { queryByText } = renderSheet(answer([stale]));
    expect(queryByText('Dolu')).not.toBeOnTheScreen();
  });

  it('does not call a car park with free places full', () => {
    const { queryByText } = renderSheet(answer([candidateObserved(Date.now() - 60_000, 'c1', 3)]));
    expect(queryByText('Dolu')).not.toBeOnTheScreen();
  });
});
