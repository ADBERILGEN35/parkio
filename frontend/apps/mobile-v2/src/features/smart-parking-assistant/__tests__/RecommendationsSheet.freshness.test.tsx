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

function candidateObserved(observedAtMs: number): ParkingCandidate {
  return {
    id: 'c1',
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
      availableSpaces: 12,
      capacityTotal: 80,
      observationTimestamp: new Date(observedAtMs).toISOString(),
    },
    sourceLabel: 'İZUM',
    reasons: [{ code: 'CLOSE_TO_DESTINATION' }, { code: 'LIVE_AVAILABILITY' }],
  } as ParkingCandidate;
}

/** The recommendations answer as the sheet reads it: received when the reading was observed. */
function answeredAt(observedAtMs: number) {
  return {
    data: {
      destination,
      generatedAt: new Date(observedAtMs).toISOString(),
      partial: false,
      inventoryStatus: 'COMPLETE',
      candidates: [candidateObserved(observedAtMs)],
    },
    isFetching: false,
    isError: false,
    isSuccess: true,
    dataUpdatedAt: observedAtMs,
  } as unknown as UseQueryResult<RecommendationResponse, Error>;
}

function renderSheet(observedAtMs: number) {
  return renderWithProviders(
    <RecommendationsSheet
      destination={destination}
      recommendations={answeredAt(observedAtMs)}
      selectedCandidateId={null}
      onSelectCandidate={jest.fn()}
      onChangeDestination={jest.fn()}
      onClearDestination={jest.fn()}
    />,
  );
}

/** #669: the cards age a cached answer on the screen clock, from the time it arrived. */
describe('RecommendationsSheet occupancy ageing', () => {
  it('shows a just-received live answer as live', () => {
    const { getByText } = renderSheet(Date.now() - 60_000);
    expect(getByText(/ · Canlı · /)).toBeTruthy();
  });

  it('shows an answer received 16 minutes ago as out of date, without its count', () => {
    const { getByText, queryByText } = renderSheet(Date.now() - 16 * 60_000);
    expect(getByText(/ · Güncel değil · /)).toBeTruthy();
    expect(queryByText(/ · Canlı · /)).toBeNull();
    expect(queryByText(/12 boş/)).toBeNull();
  });
});
