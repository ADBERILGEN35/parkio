import { render, fireEvent } from '@testing-library/react-native';
import type { ParkingCandidate } from '@parkio/types';
import { RecommendationCard } from '../RecommendationCard';

jest.mock('@/i18n/LocaleProvider', () => ({
  useT: () => (key: string, params?: Record<string, string | number>) => {
    if (key === 'assistant.rankOption' && params?.n != null) return `Option ${params.n}`;
    if (key === 'assistant.rankRecommended') return 'Recommended';
    if (key === 'assistant.channelMunicipal') return 'Municipal';
    if (key === 'assistant.channelCommunity') return 'Community';
    if (key === 'assistant.reasons.closeToDestination') return 'Close to destination';
    if (key === 'assistant.reasons.liveAvailability') return 'Live occupancy available';
    if (key === 'map.municipal.occupancy.live') return 'Live';
    if (key === 'map.municipal.spacesAvailable') {
      return `${params?.available} free · ${params?.capacity} capacity`;
    }
    if (key === 'parkedCar.parkHere.cta') return 'I parked here';
    return key;
  },
  useLocale: () => ({ locale: 'en' as const }),
}));

jest.mock('@/theme/ThemeProvider', () => ({
  useTheme: () => ({
    mode: 'light',
    colors: {
      primary: '#0050CB',
      primaryContainer: '#DCE9FF',
      onSurface: '#0B1C30',
      onSurfaceVariant: '#727687',
      outlineVariant: '#C0C6D4',
      surfaceContainer1: '#EFF4FF',
    },
  }),
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: jest.fn() }),
}));

jest.mock('@/features/parking/useParkHereAtTarget', () => ({
  useParkHereAtTarget: () => ({
    phase: 'idle',
    busy: false,
    start: jest.fn(async () => ({ status: 'success', session: {} })),
    reset: jest.fn(),
  }),
}));

const municipalCandidate: ParkingCandidate = {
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
  },
  sourceLabel: 'İZUM',
  reasons: [
    { code: 'CLOSE_TO_DESTINATION' },
    { code: 'LIVE_AVAILABILITY' },
  ],
  score: 0.91,
  scoreBreakdown: {
    distance: 0.5,
    freshness: 0.2,
    capacity: 0.1,
    confidence: 0.1,
    favourite: 0,
  },
  rankingVersion: 'DETERMINISTIC_V1',
};

describe('RecommendationCard', () => {
  it('shows recommended rank, reasons, and hides raw score', () => {
    const onSelect = jest.fn();
    const { getByTestId, getByText, queryByText } = render(
      <RecommendationCard
        candidate={municipalCandidate}
        rankIndex={0}
        selected={false}
        onSelect={onSelect}
      />,
    );
    expect(getByTestId('recommendation-card-c1')).toBeTruthy();
    expect(queryByText('0.91')).toBeNull();
    expect(queryByText('DETERMINISTIC_V1')).toBeNull();
    expect(queryByText('fac-1')).toBeNull();
    fireEvent.press(getByText('Konak İZUM'));
    expect(onSelect).toHaveBeenCalledWith(municipalCandidate);
  });

  it('preserves server order labels for later ranks', () => {
    const { getByText } = render(
      <RecommendationCard
        candidate={{ ...municipalCandidate, id: 'c2' }}
        rankIndex={2}
        selected
        onSelect={jest.fn()}
      />,
    );
    expect(getByText('Option 3')).toBeTruthy();
  });

  // #679 review: the card checked STALE_LIVE and STATIC, which the server never sends.
  describe('occupancy freshness', () => {
    function cardFor(freshness: 'LIVE' | 'AGING' | 'STALE' | 'UNAVAILABLE' | 'INVALID') {
      return render(
        <RecommendationCard
          candidate={{
            ...municipalCandidate,
            availability: { ...municipalCandidate.availability!, freshness },
          }}
          rankIndex={0}
          selected={false}
          onSelect={jest.fn()}
        />,
      );
    }

    it.each([
      ['LIVE', 'Live'],
      ['AGING', 'map.municipal.occupancy.aging'],
    ] as const)('labels %s as live data and shows its count', (freshness, label) => {
      const { getByText } = cardFor(freshness);
      expect(getByText(new RegExp(` · ${label} · 12 free · 80 capacity · `))).toBeTruthy();
    });

    it.each([
      ['STALE', 'map.municipal.occupancy.staleLive'],
      ['UNAVAILABLE', 'map.municipal.occupancy.static'],
      ['INVALID', 'map.municipal.occupancy.invalid'],
    ] as const)('labels %s and shows no count as current', (freshness, label) => {
      const { getByText, queryByText } = cardFor(freshness);
      expect(getByText(new RegExp(` · ${label} · `))).toBeTruthy();
      expect(queryByText(/12 free/)).toBeNull();
    });
  });

  // #669: a cached answer ages on the screen clock, as the same facility does on the map.
  describe('occupancy ageing', () => {
    const OBSERVED_AT = '2026-11-30T10:00:00Z';
    const OBSERVED_MS = Date.parse(OBSERVED_AT);
    const observed = {
      ...municipalCandidate,
      availability: { ...municipalCandidate.availability!, observationTimestamp: OBSERVED_AT },
    };

    function cardAt(elapsedMs: number) {
      return render(
        <RecommendationCard
          candidate={observed}
          rankIndex={0}
          selected={false}
          onSelect={jest.fn()}
          clock={{ nowMs: OBSERVED_MS + elapsedMs, receivedAtMs: OBSERVED_MS }}
        />,
      );
    }

    it('keeps a fresh answer live, with its count and reason', () => {
      const { getByText } = cardAt(60_000);
      expect(getByText(/ · Live · 12 free · 80 capacity · /)).toBeTruthy();
      expect(getByText(/Live occupancy available/)).toBeTruthy();
    });

    it('reads aging past the aging bound, still with its count', () => {
      const { getByText } = cardAt(6 * 60_000);
      expect(getByText(/ · map\.municipal\.occupancy\.aging · 12 free · /)).toBeTruthy();
    });

    it('stops showing the count and the live reason once the answer is out of date', () => {
      const { getByText, queryByText } = cardAt(16 * 60_000);
      expect(getByText(/ · map\.municipal\.occupancy\.staleLive · /)).toBeTruthy();
      expect(queryByText(/12 free/)).toBeNull();
      expect(queryByText(/Live occupancy available/)).toBeNull();
      expect(getByText(/Close to destination/)).toBeTruthy();
    });
  });
});
