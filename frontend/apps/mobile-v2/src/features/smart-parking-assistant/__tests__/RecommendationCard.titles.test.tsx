import { screen } from '@testing-library/react-native';
import {
  RECOMMENDATION_REASON_KEYS,
  recommendationCommunityStatusKey,
  recommendationTitleKey,
} from '@parkio/geo';
import type { ParkingCandidate, RecommendationReasonCode } from '@parkio/types';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RecommendationCard } from '../RecommendationCard';

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: jest.fn() }),
}));
jest.mock('@/features/parking/useParkHereAtTarget', () => ({
  useParkHereAtTarget: () => ({ phase: 'idle', busy: false, start: jest.fn(), reset: jest.fn() }),
}));

function candidate(overrides: Partial<ParkingCandidate> = {}): ParkingCandidate {
  return {
    id: 'c1',
    channel: 'COMMUNITY_SPOT',
    refId: 'spot-1',
    title: 'Community parking',
    latitude: 38.42,
    longitude: 27.13,
    distanceMeters: 220,
    baselineOrder: 0,
    availability: { kind: 'COMMUNITY', communityStatus: 'ACTIVE' },
    reasons: [],
    ...overrides,
  };
}

function renderCard(value: ParkingCandidate) {
  return renderWithProviders(
    <RecommendationCard candidate={value} rankIndex={0} selected={false} onSelect={jest.fn()} />,
  );
}

/** PKG-09: the cards use the shared keys, so the server's English placeholders never show. */
describe('RecommendationCard titles, status and reasons', () => {
  it('shows a community spot without a name in the user’s language', () => {
    renderCard(candidate());
    expect(screen.getByText(tr['assistant.titleFallback.community'])).toBeTruthy();
    expect(screen.queryByText('Community parking')).toBeNull();
  });

  it('shows an unnamed facility by its type', () => {
    renderCard(
      candidate({
        channel: 'MUNICIPAL_FACILITY',
        title: 'on street',
        availability: { kind: 'MUNICIPAL', freshness: 'UNAVAILABLE' },
      }),
    );
    expect(screen.getByText(tr['assistant.titleFallback.onStreet'])).toBeTruthy();
    expect(screen.queryByText('on street')).toBeNull();
  });

  it('keeps a real name as it is', () => {
    renderCard(candidate({ title: 'Örnek sokak 12' }));
    expect(screen.getByText('Örnek sokak 12')).toBeTruthy();
  });

  it('names a community spot’s status, and never shows a raw status name', () => {
    const { unmount } = renderCard(
      candidate({ availability: { kind: 'COMMUNITY', communityStatus: 'SUSPICIOUS' } }),
    );
    expect(screen.getByText(new RegExp(tr['assistant.communityStatus.suspicious']))).toBeTruthy();
    unmount();
    renderCard(candidate({ availability: { kind: 'COMMUNITY', communityStatus: 'FILLED' } }));
    expect(screen.queryByText(/FILLED/)).toBeNull();
  });

  it('shows a reason this build knows, and nothing for one it does not', () => {
    renderCard(
      candidate({
        reasons: [
          { code: 'NEW_REASON' as RecommendationReasonCode },
          { code: 'CLOSE_TO_DESTINATION' },
        ],
      }),
    );
    expect(screen.getByText(tr['assistant.reasons.closeToDestination'])).toBeTruthy();
    expect(screen.queryByText(/NEW_REASON|assistant\.reasons/)).toBeNull();
  });

  it('has a Turkish and an English string for every shared key', () => {
    const keys = [
      ...Object.values(RECOMMENDATION_REASON_KEYS),
      ...['community parking'].map((title) =>
        recommendationTitleKey({ channel: 'COMMUNITY_SPOT', title }),
      ),
      ...['municipal facility', 'unknown', 'on street', 'off street'].map((title) =>
        recommendationTitleKey({ channel: 'MUNICIPAL_FACILITY', title }),
      ),
      ...['ACTIVE', 'VERIFIED', 'SUSPICIOUS'].map((status) =>
        recommendationCommunityStatusKey(status),
      ),
    ];
    for (const key of keys) {
      expect(key).not.toBeNull();
      expect(tr[key as keyof typeof tr]).toEqual(expect.any(String));
      expect(en[key as keyof typeof en]).toEqual(expect.any(String));
    }
  });
});
