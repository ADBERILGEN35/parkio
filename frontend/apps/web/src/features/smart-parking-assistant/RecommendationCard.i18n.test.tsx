import { RECOMMENDATION_REASON_KEYS } from '@parkio/geo';
import type { ParkingCandidate } from '@parkio/types';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { renderWithProviders, withLocale } from '@/test/utils';
import { RecommendationCard } from './RecommendationCard';

vi.mock('@/features/parked-car', () => ({
  ParkHereAtFacilityButton: ({ displayLabel }: { displayLabel: string }) => (
    <span data-testid="park-here-label">{displayLabel}</span>
  ),
}));

const municipal: ParkingCandidate = {
  id: 'cand-1',
  channel: 'MUNICIPAL_FACILITY',
  refId: 'fac-1',
  title: 'on street',
  latitude: 38.42,
  longitude: 27.13,
  distanceMeters: 240,
  baselineOrder: 0,
  sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
  availability: { kind: 'MUNICIPAL', freshness: 'UNAVAILABLE' },
  reasons: [],
};
const fromOsm: ParkingCandidate = {
  ...municipal,
  sourceLabel: 'OpenStreetMap contributors / Geofabrik GmbH',
};
const community: ParkingCandidate = {
  ...municipal,
  channel: 'COMMUNITY_SPOT',
  title: 'Community parking',
  sourceLabel: null,
  availability: { kind: 'COMMUNITY', freshness: 'LIVE', communityStatus: 'ACTIVE' },
};

function renderCard(candidate: ParkingCandidate) {
  return renderWithProviders(
    <RecommendationCard candidate={candidate} rankIndex={0} selected={false} onSelect={vi.fn()} parkHereEnabled />,
  );
}
const title = () => screen.getByRole('heading', { level: 3 }).textContent;

/** parking-service names a nameless candidate in English and sends status and reason codes. */
describe('RecommendationCard texts', () => {
  it.each([
    [community, 'Community parking', 'Topluluk park yeri'],
    [municipal, 'Municipal facility', 'Belediye otoparkı'],
    [municipal, 'unknown', 'Belediye otoparkı'],
    [municipal, 'on street', 'Cadde üzeri otopark'],
    [municipal, 'off street', 'Otopark'],
    [fromOsm, 'Municipal facility', 'Otopark'],
    [fromOsm, 'unknown', 'Otopark'],
    [fromOsm, 'on street', 'Cadde üzeri otopark'],
  ])('translates the placeholder title of $channel: %s', async (candidate, placeholder, shown) => {
    await withLocale('tr');
    renderCard({ ...candidate, title: placeholder });
    expect(title()).toBe(shown);
    expect(screen.queryByText(placeholder)).not.toBeInTheDocument();
  });

  // As the card of the same car park says it (LK-26).
  it.each([
    ['a municipality', municipal, 'Belediye'],
    // The server writes this one with the Turkish İ.
    ['İZELMAN', { ...municipal, sourceLabel: 'İZELMAN A.Ş.' }, 'Belediye'],
    ['OpenStreetMap alone', fromOsm, 'Otopark'],
    ['a driver', community, 'Topluluk'],
  ])('says where a recommendation known from %s belongs', async (_, candidate, chip) => {
    await withLocale('tr');
    renderCard({ ...candidate, title: 'Konak' });
    const chips = ['Belediye', 'Otopark', 'Topluluk'].filter((text) => screen.queryByText(text));
    expect(chips).toEqual([chip]);
  });

  it('keeps a real name, and saves the parked car under the name the card shows', async () => {
    await withLocale('tr');
    const { unmount } = renderCard({ ...municipal, title: 'Konak Otoparkı' });
    expect(title()).toBe('Konak Otoparkı');
    expect(screen.getByTestId('park-here-label')).toHaveTextContent('Konak Otoparkı');
    unmount();

    renderCard(municipal);
    expect(screen.getByTestId('park-here-label')).toHaveTextContent('Cadde üzeri otopark');
  });

  it('hands the shown name on when the card is chosen', async () => {
    await withLocale('tr');
    const onSelect = vi.fn();
    renderWithProviders(
      <RecommendationCard candidate={community} rankIndex={0} selected={false} onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByRole('button', { pressed: false }));
    // The map writes it as the place it searches around.
    expect(onSelect).toHaveBeenCalledWith({ ...community, title: 'Topluluk park yeri' });
  });

  it.each([
    ['ACTIVE', 'Aktif'],
    ['VERIFIED', 'Doğrulandı'],
    ['SUSPICIOUS', 'Topluluk uyarısı var'],
  ])('translates the community status %s', async (communityStatus, shown) => {
    await withLocale('tr');
    renderCard({ ...community, availability: { ...community.availability!, communityStatus } });
    expect(screen.getByText(new RegExp(shown))).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(communityStatus))).not.toBeInTheDocument();
  });

  it('shows nothing for a status or a reason this build does not know', () => {
    renderCard({
      ...community,
      availability: { ...community.availability!, communityStatus: 'SOMETHING_NEW' },
      reasons: [{ code: 'SOMETHING_NEW' }, { code: 'CLOSE_TO_DESTINATION' }] as unknown as ParkingCandidate['reasons'],
    });
    expect(screen.queryByText(/SOMETHING_NEW|assistant\./)).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('has a text for every shared key in both languages', () => {
    const keys = [
      ...Object.values(RECOMMENDATION_REASON_KEYS),
      ...['community', 'municipal', 'onStreet', 'offStreet'].map((key) => `assistant.titleFallback.${key}`),
      ...['active', 'verified', 'suspicious'].map((key) => `assistant.communityStatus.${key}`),
    ];
    for (const lng of ['tr', 'en']) {
      for (const key of keys) expect(i18n.getResource(lng, 'map', key), `${lng} ${key}`).toEqual(expect.any(String));
    }
  });
});
