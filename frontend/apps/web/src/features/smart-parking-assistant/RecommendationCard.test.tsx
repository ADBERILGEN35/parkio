import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ParkingCandidate } from '@parkio/types';
import { RecommendationCard } from '@/features/smart-parking-assistant/RecommendationCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'assistant.rankRecommended') return 'Önerilen';
      if (key === 'assistant.rankOption') return `${opts?.n}. seçenek`;
      if (key === 'assistant.channelMunicipal') return 'Belediye';
      if (key === 'assistant.channelCommunity') return 'Topluluk';
      if (key === 'assistant.reasons.closeToDestination') return 'Hedefe yakın';
      if (key === 'assistant.reasons.liveAvailability') return 'Canlı doluluk verisi var';
      if (key === 'assistant.freshnessLive') return 'Canlı doluluk';
      if (key === 'assistant.spacesAvailable') return `${opts?.available} / ${opts?.capacity} boş`;
      if (key === 'assistant.reasonsAria') return 'reasons';
      if (key === 'assistant.full') return 'Dolu';
      if (key === 'parkedCar.parkHere.cta') return 'Buraya park ettim';
      if (key === 'parkedCar.parkHere.a11y') return 'park a11y';
      if (key === 'parkedCar.parkHere.saving') return 'Kaydediliyor…';
      return key;
    },
  }),
}));

vi.mock('@/features/parked-car', () => ({
  ParkHereAtFacilityButton: () => null,
}));

const candidate: ParkingCandidate = {
  id: 'cand-1',
  channel: 'MUNICIPAL_FACILITY',
  refId: 'fac-1',
  title: 'İZUM Konak Otoparkı',
  latitude: 38.41,
  longitude: 27.12,
  distanceMeters: 240,
  baselineOrder: 0,
  sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
  availability: {
    kind: 'MUNICIPAL',
    freshness: 'LIVE',
    availableSpaces: 12,
    capacityTotal: 100,
  },
  reasons: [
    { code: 'CLOSE_TO_DESTINATION' },
    { code: 'LIVE_AVAILABILITY' },
  ],
  score: 0.9,
  scoreBreakdown: {
    distance: 1,
    freshness: 1,
    capacity: 1,
    confidence: 1,
    favourite: 0,
  },
  rankingVersion: 'DETERMINISTIC_V1',
};

describe('RecommendationCard', () => {
  it('shows product fields and hides raw score', () => {
    const onSelect = vi.fn();
    render(
      <RecommendationCard
        candidate={candidate}
        rankIndex={0}
        selected={false}
        onSelect={onSelect}
        rankingApplied
      />,
    );

    expect(screen.getByText('Önerilen')).toBeInTheDocument();
    expect(screen.getByText('İZUM Konak Otoparkı')).toBeInTheDocument();
    expect(screen.getByText('Hedefe yakın')).toBeInTheDocument();
    expect(screen.getByText('Canlı doluluk verisi var')).toBeInTheDocument();
    expect(screen.queryByText('0.9')).not.toBeInTheDocument();
    expect(screen.queryByText(/scoreBreakdown/i)).not.toBeInTheDocument();
    expect(screen.queryByText('fac-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { pressed: false }));
    expect(onSelect).toHaveBeenCalledWith(candidate);
  });

  it('preserves server rank label for later options', () => {
    render(
      <RecommendationCard
        candidate={candidate}
        rankIndex={2}
        selected
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText('3. seçenek')).toBeInTheDocument();
    expect(screen.getByRole('button', { pressed: true })).toBeInTheDocument();
  });

  it('calls the first card a recommendation only when the server ranked the answer', () => {
    render(
      <RecommendationCard candidate={candidate} rankIndex={0} selected={false} onSelect={vi.fn()} />,
    );
    // Without ranking the order is by distance alone.
    expect(screen.getByText('1. seçenek')).toBeInTheDocument();
    expect(screen.queryByText('Önerilen')).not.toBeInTheDocument();
  });

  it('labels a car park whose live reading has no free place as full', () => {
    const full: ParkingCandidate = {
      ...candidate,
      availability: { ...candidate.availability!, availableSpaces: 0 },
    };
    const { rerender } = render(
      <RecommendationCard candidate={full} rankIndex={1} selected={false} onSelect={vi.fn()} />,
    );
    expect(screen.getByText('Dolu')).toBeInTheDocument();
    expect(screen.getByText('Canlı doluluk · 0 / 100 boş')).toBeInTheDocument();

    // Free places, or a reading too old to trust, are not "full".
    rerender(
      <RecommendationCard candidate={candidate} rankIndex={1} selected={false} onSelect={vi.fn()} />,
    );
    expect(screen.queryByText('Dolu')).not.toBeInTheDocument();
    rerender(
      <RecommendationCard
        candidate={{ ...full, availability: { ...full.availability!, freshness: 'STALE' } }}
        rankIndex={1}
        selected={false}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByText('Dolu')).not.toBeInTheDocument();
  });

  it('never recommends a full car park, even first in a ranked answer', () => {
    render(
      <RecommendationCard
        candidate={{ ...candidate, availability: { ...candidate.availability!, availableSpaces: 0 } }}
        rankIndex={0}
        selected={false}
        onSelect={vi.fn()}
        rankingApplied
      />,
    );
    expect(screen.getByText('Dolu')).toBeInTheDocument();
    expect(screen.getByText('1. seçenek')).toBeInTheDocument();
    expect(screen.queryByText('Önerilen')).not.toBeInTheDocument();
  });

  it('shows a candidate with no reasons', () => {
    render(
      <RecommendationCard
        candidate={{ ...candidate, reasons: [] }}
        rankIndex={1}
        selected={false}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText('İZUM Konak Otoparkı')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'reasons' })).not.toBeInTheDocument();
  });

  // #718: a card ages a cached answer as the facility it points to does (#701, #713).
  describe('occupancy ageing', () => {
    const OBSERVED_AT = '2026-11-30T10:00:00Z';
    const OBSERVED_MS = Date.parse(OBSERVED_AT);
    const observed: ParkingCandidate = {
      ...candidate,
      availability: { ...candidate.availability!, observationTimestamp: OBSERVED_AT },
    };

    /** A frozen clock: the answer arrived as the reading was observed. */
    function renderAt(elapsedMs: number) {
      return render(
        <RecommendationCard
          candidate={observed}
          rankIndex={0}
          selected={false}
          onSelect={vi.fn()}
          clock={{ nowMs: OBSERVED_MS + elapsedMs, receivedAtMs: OBSERVED_MS }}
        />,
      );
    }

    it('keeps a fresh answer live, with its count and reason', () => {
      renderAt(60_000);
      expect(screen.getByText('Canlı doluluk · 12 / 100 boş')).toBeInTheDocument();
      expect(screen.getByText('Canlı doluluk verisi var')).toBeInTheDocument();
    });

    it('reads aging past the aging bound, still with its count', () => {
      renderAt(6 * 60_000);
      expect(screen.getByText('assistant.freshnessAging · 12 / 100 boş')).toBeInTheDocument();
    });

    it('downgrades an answer past the freshness bound, without its count or live reason', () => {
      renderAt(16 * 60_000);
      expect(screen.getByText('assistant.freshnessStale')).toBeInTheDocument();
      expect(screen.queryByText(/12 \/ 100 boş/)).not.toBeInTheDocument();
      expect(screen.queryByText('Canlı doluluk verisi var')).not.toBeInTheDocument();
      expect(screen.getByText('Hedefe yakın')).toBeInTheDocument();
    });

    it('shows no count for an answer the server already called stale', () => {
      render(
        <RecommendationCard
          candidate={{ ...candidate, availability: { ...candidate.availability!, freshness: 'STALE' } }}
          rankIndex={0}
          selected={false}
          onSelect={vi.fn()}
        />,
      );
      expect(screen.getByText('assistant.freshnessStale')).toBeInTheDocument();
      expect(screen.queryByText(/12 \/ 100 boş/)).not.toBeInTheDocument();
    });
  });
});
