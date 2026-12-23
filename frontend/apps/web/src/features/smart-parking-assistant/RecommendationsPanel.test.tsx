import { axe } from 'jest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { ParkingCandidate, RecommendationResponse } from '@parkio/types';
import type { UseQueryResult } from '@tanstack/react-query';
import { renderWithProviders } from '@/test/utils';
import { RecommendationsPanel } from './RecommendationsPanel';

const OBSERVED_AT = '2026-11-30T10:00:00Z';
const OBSERVED_MS = Date.parse(OBSERVED_AT);
const destination = { label: 'Konak', latitude: 38.42, longitude: 27.13, source: 'GEOCODING' } as const;

const candidate: ParkingCandidate = {
  id: 'cand-1',
  channel: 'MUNICIPAL_FACILITY',
  refId: 'fac-1',
  title: 'Konak Otoparkı',
  latitude: 38.42,
  longitude: 27.13,
  distanceMeters: 240,
  baselineOrder: 0,
  sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
  availability: {
    kind: 'MUNICIPAL',
    freshness: 'LIVE',
    availableSpaces: 12,
    capacityTotal: 100,
    observationTimestamp: OBSERVED_AT,
  },
  reasons: [{ code: 'CLOSE_TO_DESTINATION' }],
};

/** The recommendations answer, received as the reading was observed. */
const answer = {
  data: {
    destination,
    generatedAt: OBSERVED_AT,
    partial: false,
    inventoryStatus: 'COMPLETE',
    candidates: [candidate],
  },
  isFetching: false,
  isError: false,
  isSuccess: true,
  dataUpdatedAt: OBSERVED_MS,
  refetch: vi.fn(),
} as unknown as UseQueryResult<RecommendationResponse, Error>;

/** Renders the panel with the page clock frozen `elapsedMs` after the answer arrived. */
function renderPanelAt(elapsedMs: number, recommendations = answer) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(OBSERVED_MS + elapsedMs);
  return renderWithProviders(
    <RecommendationsPanel
      destination={destination}
      recommendations={recommendations}
      selectedCandidateId={null}
      onSelectCandidate={vi.fn()}
      onClearDestination={vi.fn()}
      onChangeDestination={vi.fn()}
    />,
  );
}

/** #718: the cards age a cached answer from the time it arrived, on the page clock. */
describe('RecommendationsPanel occupancy ageing', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a just-received live answer as live, with its count', () => {
    renderPanelAt(60_000);
    expect(screen.getByText('Live availability · 12 / 100 free')).toBeInTheDocument();
  });

  it.each([
    [1240, 'Live availability · 1,018 / 1,240 free'],
    [null, 'Live availability · Free spaces: 1,018'],
  ])('groups large counts, with a capacity of %s (LK-17)', (capacityTotal, text) => {
    const large = { ...candidate, availability: { ...candidate.availability, availableSpaces: 1018, capacityTotal } };
    renderPanelAt(60_000, {
      ...answer,
      data: { ...answer.data, candidates: [large] },
    } as unknown as UseQueryResult<RecommendationResponse, Error>);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('shows an answer received 16 minutes ago as stale, without its count', () => {
    renderPanelAt(16 * 60_000);
    expect(screen.getByText('Stale availability data')).toBeInTheDocument();
    expect(screen.queryByText(/12 \/ 100 free/)).not.toBeInTheDocument();
  });
});

describe('RecommendationsPanel while loading', () => {
  it('says so in the panel, and does not cover the page', async () => {
    const loading = {
      ...answer,
      data: undefined,
      isFetching: true,
      isSuccess: false,
    } as unknown as UseQueryResult<RecommendationResponse, Error>;
    const { container } = renderWithProviders(
      <RecommendationsPanel
        destination={destination}
        recommendations={loading}
        selectedCandidateId={null}
        onSelectCandidate={vi.fn()}
        onClearDestination={vi.fn()}
        onChangeDestination={vi.fn()}
      />,
    );
    const status = screen.getByRole('status', { name: 'Loading parking options' });
    expect(screen.getByTestId('assistant-recommendations-panel')).toContainElement(status);
    // The map page's skeleton is a fixed, viewport-sized layer.
    expect(status.querySelector('.fixed')).toBeNull();
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('RecommendationsPanel ranking', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const withRanking = (rankingStatus: RecommendationResponse['rankingStatus']) =>
    ({ ...answer, data: { ...answer.data!, rankingStatus } }) as UseQueryResult<RecommendationResponse, Error>;

  it('marks the first candidate recommended when the server applied ranking', () => {
    renderPanelAt(0, withRanking('APPLIED'));
    expect(screen.getByText('Recommended')).toBeInTheDocument();
  });

  it.each(['DISABLED', 'FALLBACK', undefined] as const)(
    'marks no candidate recommended when ranking is %s',
    (rankingStatus) => {
      renderPanelAt(0, withRanking(rankingStatus));
      expect(screen.getByText('Option 1')).toBeInTheDocument();
      expect(screen.queryByText('Recommended')).not.toBeInTheDocument();
    },
  );
});
