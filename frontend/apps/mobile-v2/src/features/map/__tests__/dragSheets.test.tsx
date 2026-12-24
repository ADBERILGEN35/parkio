import type { MunicipalFacility, PublicSpot, RecommendationResponse } from '@parkio/types';
import type { UseQueryResult } from '@tanstack/react-query';
import React, { type ReactElement, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { RecommendationsSheet } from '@/features/smart-parking-assistant/RecommendationsSheet';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import { MunicipalFacilitySheet } from '../MunicipalFacilitySheet';
import { SpotSheet } from '../SpotSheet';

type SheetProps = Record<string, unknown> & {
  children?: ReactNode;
  onChange?: (index: number) => void;
  handleComponent?: React.ComponentType;
  backgroundComponent?: React.ComponentType;
};

/** What the library is given. */
let mockGiven: SheetProps = {};
const mockSheet = { expand: jest.fn(), collapse: jest.fn(), close: jest.fn() };

// The moving part of the library cannot run here. What it says where it is given nothing is its own all the same.
jest.mock('@gorhom/bottom-sheet', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const { ScrollView, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const library = '@gorhom/bottom-sheet/src/components';
  const defaults = jest.requireActual<Record<string, unknown>>(`${library}/bottomSheet/constants`);
  const { BottomSheetBackground } = jest.requireActual<Record<string, React.ComponentType>>(
    `${library}/bottomSheetBackground/BottomSheetBackground`,
  );
  const { default: BottomSheetHandle } = jest.requireActual<Record<string, React.ComponentType>>(
    `${library}/bottomSheetHandle/BottomSheetHandle`,
  );
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(function BottomSheet(props: SheetProps, _ref: unknown) {
      mockGiven = props;
      const {
        accessible = defaults.DEFAULT_ACCESSIBLE,
        accessibilityLabel = defaults.DEFAULT_ACCESSIBILITY_LABEL,
        accessibilityRole = defaults.DEFAULT_ACCESSIBILITY_ROLE,
        backgroundComponent: Background = BottomSheetBackground,
        handleComponent: Handle = BottomSheetHandle,
      } = props;
      return (
        <View {...({ accessible, accessibilityLabel, accessibilityRole } as object)} testID="sheet">
          <Background />
          <Handle />
          {props.children}
        </View>
      );
    }),
    BottomSheetScrollView: ScrollView,
    BottomSheetFlatList: () => null,
    useBottomSheet: () => mockSheet,
  };
});
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('@/features/spots/useSpotPhoto', () => ({
  useSpotPhoto: () => ({ data: undefined, isError: false, refetch: jest.fn() }),
}));
jest.mock('@/features/spots/SpotActions', () => ({ SpotActions: () => null }));
jest.mock('@/features/parking/useParkHereAtTarget', () => ({
  useParkHereAtTarget: () => ({ phase: 'idle', busy: false, start: jest.fn(), reset: jest.fn() }),
}));

const spot = {
  id: '0b8f6c3a-0000-4000-8000-000000000010',
  mediaId: '0b8f6c3a-0000-4000-8000-000000000011',
  latitude: 38.424,
  longitude: 27.143,
  addressText: 'Örnek Sokak',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2999-01-01T00:00:00Z',
  createdAt: '2026-12-24T09:00:00Z',
  updatedAt: '2026-12-24T09:00:00Z',
} as PublicSpot;

const facility = {
  id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
  displayName: 'Sentetik Otopark',
  operatorName: null,
  facilityType: 'OFF_STREET',
  addressText: 'Konak',
  latitude: 38.4237,
  longitude: 27.1428,
  capacityTotal: 120,
  availableSpaces: null,
  occupiedSpaces: null,
  freshness: 'UNAVAILABLE',
  attribution: 'Sentetik kaynak',
  sourceLabel: 'Sentetik kaynak',
  lastUpdatedAt: null,
  contributingSourceKeys: [],
  selectedFieldProvenanceSummary: null,
  registryConfidenceOrReviewStatus: null,
  availabilitySource: null,
  availabilityFreshness: 'UNAVAILABLE',
  availabilityObservationTimestamp: null,
} as MunicipalFacility;

const recommendations = {
  data: { candidates: [], partial: false, inventoryStatus: 'COMPLETE', generatedAt: '2026-12-24T09:00:00Z' },
  isFetching: false,
  isError: false,
  isSuccess: true,
  dataUpdatedAt: Date.parse('2026-12-24T09:00:00Z'),
} as unknown as UseQueryResult<RecommendationResponse, Error>;

const SHEETS: [string, string, ReactElement][] = [
  [
    'a shared spot',
    'Örnek Sokak',
    <SpotSheet key="spot" spot={spot} distanceMeters={80} onClose={jest.fn()} onOpenDetail={jest.fn()} />,
  ],
  [
    'a car park',
    'Sentetik Otopark',
    <MunicipalFacilitySheet key="car-park" facility={facility} distanceMeters={250} onClose={jest.fn()} />,
  ],
  [
    'the recommendations',
    'Konak için park seçenekleri',
    <RecommendationsSheet
      key="recommendations"
      destination={{ label: 'Konak', latitude: 38.42, longitude: 27.13, source: 'GEOCODING' }}
      recommendations={recommendations}
      selectedCandidateId={null}
      onSelectCandidate={jest.fn()}
      onChangeDestination={jest.fn()}
      onClearDestination={jest.fn()}
    />,
  ],
];

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

/**
 * AY-15. An element that is `accessible` hides everything inside it on an iPhone, and the library makes the whole sheet
 * one, called "Bottom Sheet". The other tests put plain views in its place, so its defaults never show there.
 */
describe.each(SHEETS)('the sheet of %s', (_name, title, sheet) => {
  it('is no element of its own, so that what is in it can be reached', () => {
    renderWithProviders(sheet);
    // Picked out first: a failing check would print everything the sheet holds, until the memory is full.
    const { accessible, accessibilityLabel, accessibilityRole } = mockGiven;
    expect([accessible, accessibilityLabel, accessibilityRole]).toEqual([false, null, null]);
    const english = screen.queryAllByLabelText(/bottom sheet/i).map((part) => part.props.accessibilityLabel as string);
    expect(english).toEqual([]);
  });

  it('has a heading, which is said when the sheet opens', () => {
    const said = listenOnIos();
    renderWithProviders(sheet);
    const heading = screen.getByRole('header', { name: title });
    expect(liveRegionOf(heading) === heading).toBe(true);
    expect(said()).toEqual([title]);
  });

  it('is raised and lowered with a press as well, which is no gesture that a reader cannot make', () => {
    renderWithProviders(sheet);
    fireEvent.press(screen.getByRole('button', { name: 'Paneli genişlet' }));
    expect(mockSheet.expand).toHaveBeenCalledTimes(1);

    act(() => mockGiven.onChange?.(1));
    fireEvent.press(screen.getByRole('button', { name: 'Paneli daralt' }));
    expect(mockSheet.collapse).toHaveBeenCalledTimes(1);
  });
});

describe('a sheet that can be closed by dragging it down', () => {
  it('can be closed by a screen reader too', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    renderWithProviders(SHEETS[0]![2]);
    const grip = screen.getByRole('button', { name: 'Paneli genişlet' });
    expect(grip.props.accessibilityActions).toEqual([{ name: 'close', label: 'Kapat' }]);
    fireEvent(grip, 'accessibilityAction', { nativeEvent: { actionName: 'close' } });
    expect(mockSheet.close).toHaveBeenCalledTimes(1);
  });
});
