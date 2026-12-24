import {
  PARKING_STATUSES,
  type ParkingStatus,
  type PublicSpot,
  type Spot,
  type SpotRejection,
} from '@parkio/types';
import { getSpotStatusVisual } from '@parkio/ui';
import { http, HttpResponse } from 'msw';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { SelectedSpotPreview } from '@/components/map/SelectedSpotPreview';
import { SpotResultCard } from '@/components/product/SpotResultCard';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { MySpotsPage } from './MySpotsPage';
import { SpotDetailPage } from './SpotDetailPage';

// Leaflet needs real DOM sizing/canvas that jsdom lacks; the map is not under test here.
vi.mock('@/components/map/SpotMap', () => ({
  SpotMap: () => null,
}));

const SPOT_ID = '0b8f6c3a-1111-0000-0000-000000000001';
const MEDIA_ID = '0b8f6c3a-1111-0000-0000-000000000002';
const OWNER_ID = '0b8f6c3a-1111-0000-0000-000000000003';

/**
 * A spot still awaiting a verdict. `expiresAt` is null while pending — the UI must never
 * invent a countdown from a missing lifetime.
 */
function pendingSpot(status: ParkingStatus): PublicSpot {
  return {
    id: SPOT_ID,
    mediaId: MEDIA_ID,
    latitude: 41.01,
    longitude: 29.02,
    addressText: 'Review Street 1',
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status,
    expiresAt: null,
    createdAt: '2026-06-11T09:00:00Z',
    updatedAt: '2026-06-11T09:00:00Z',
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * #808: a spot submitted 73 days ago whose `updatedAt` some bookkeeping moved a minute ago —
 * a change the owner cannot see, which must not make the submission look new.
 */
function agedInReview(): Pick<PublicSpot, 'createdAt' | 'updatedAt'> {
  const now = Date.now();
  return {
    createdAt: new Date(now - 73 * DAY_MS).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
  };
}

function ownedSpot(status: ParkingStatus): Spot {
  return {
    ...pendingSpot(status),
    ownerUserId: OWNER_ID,
    confidenceScore: 1,
    verificationCount: 0,
    filledReportCount: 0,
  };
}

function rejectedBy(source: string, code: string): SpotRejection {
  return {
    code,
    message: null,
    source,
    rejectedAt: '2026-06-11T09:05:00Z',
    rejectedBy: null,
    policyVersion: null,
  };
}

function serveSpot(spot: PublicSpot) {
  server.use(
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(spot)),
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
      HttpResponse.json({
        spotId: SPOT_ID,
        mediaId: MEDIA_ID,
        accessUrl: 'https://signed.example/photo.jpg',
        expiresAt: '2026-06-11T10:05:00Z',
      }),
    ),
  );
}

function renderDetail() {
  // The action card asks whether the spot is the viewer's own (#810); here, it is not.
  server.use(
    http.get(`${API_BASE}/parking/my-spots`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/parking/my-spots/:spotId`, () =>
      HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'), { status: 404 }),
    ),
  );
  return renderWithProviders(
    <Routes>
      <Route path="/spots/:spotId" element={<SpotDetailPage />} />
    </Routes>,
    { authRoles: ['USER'], initialEntries: [`/spots/${SPOT_ID}`] },
  );
}

describe('spot lifecycle status presentation', () => {
  it('gives every lifecycle state its own distinguishable badge', () => {
    const labels = PARKING_STATUSES.map((status) => getSpotStatusVisual(status).label);
    const icons = PARKING_STATUSES.map((status) => getSpotStatusVisual(status).icon);

    // A user must always be able to tell pending, approved, rejected, review-failed and
    // expired apart — no lifecycle state may share another's label.
    expect(new Set(labels).size).toBe(PARKING_STATUSES.length);
    expect(labels).toContain('Under review');
    expect(labels).toContain('Review failed');
    expect(labels).toContain('Expired');
    expect(labels).toContain('Rejected');
    expect(icons.every((icon) => icon.length > 0)).toBe(true);
  });

  it('never renders an unknown badge for a status the backend can return', () => {
    for (const status of PARKING_STATUSES) {
      expect(getSpotStatusVisual(status).label).not.toBe('Unknown');
    }
  });
});

describe('SpotDetailPage lifecycle states', () => {
  it('shows a review-failed spot as failed rather than pending forever', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json(pendingSpot('REVIEW_FAILED')),
      ),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json({
          spotId: SPOT_ID,
          mediaId: MEDIA_ID,
          accessUrl: 'https://signed.example/photo.jpg',
          expiresAt: '2026-06-11T10:05:00Z',
        }),
      ),
    );

    renderDetail();

    expect(await screen.findByText('Not reviewed in time')).toBeInTheDocument();
    expect(screen.queryByText('Under review')).not.toBeInTheDocument();
  });

  it('tells the owner why a review-failed spot was not published', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json(pendingSpot('REVIEW_FAILED')),
      ),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json({
          spotId: SPOT_ID,
          mediaId: MEDIA_ID,
          accessUrl: 'https://signed.example/photo.jpg',
          expiresAt: '2026-06-11T10:05:00Z',
        }),
      ),
    );

    renderDetail();

    expect(await screen.findByText('Review could not be completed')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This submission was not reviewed in time, so it was not published. Your score is unaffected — you can share it again.',
      ),
    ).toBeInTheDocument();
    // The review ended, so the lifetime will never start: no "after review" promise.
    expect(screen.queryByText('Starts after review')).not.toBeInTheDocument();
    expect(screen.getAllByText('Not published')).not.toHaveLength(0);
    // The terminal note names the status the way the badge does, never the raw code.
    expect(
      screen.getByText('Status: Not reviewed in time. This spot can no longer be verified or claimed.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/review_failed/i)).not.toBeInTheDocument();
  });

  it('does not present a countdown while under review when expiresAt is null', async () => {
    server.use(
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () =>
        HttpResponse.json(pendingSpot('PENDING_REVIEW')),
      ),
      http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
        HttpResponse.json({
          spotId: SPOT_ID,
          mediaId: MEDIA_ID,
          accessUrl: 'https://signed.example/photo.jpg',
          expiresAt: '2026-06-11T10:05:00Z',
        }),
      ),
    );

    renderDetail();

    expect(await screen.findByText('Under review')).toBeInTheDocument();
    // The lifetime has not started, so the expiry tile says so instead of counting down.
    expect(await screen.findAllByText('Starts after review')).not.toHaveLength(0);
  });

  it('shows a spot under review with the age of its submission, not as fresh', async () => {
    serveSpot({ ...pendingSpot('PENDING_REVIEW'), ...agedInReview() });

    renderDetail();

    expect(await screen.findByText('Under review')).toBeInTheDocument();
    expect(screen.getByText(/submitted 73d ago/)).toBeInTheDocument();
    // No freshness badge: nobody has confirmed the spot yet.
    expect(screen.queryByText('Fresh')).not.toBeInTheDocument();
    expect(screen.queryByText(/updated 1m ago/)).not.toBeInTheDocument();
  });

  it('does not promise a rejected spot a lifetime after the review', async () => {
    serveSpot(pendingSpot('REJECTED'));

    renderDetail();

    expect(await screen.findAllByText('Not published')).not.toHaveLength(0);
    expect(screen.queryByText('Starts after review')).not.toBeInTheDocument();
    expect(screen.queryByText('Fresh')).not.toBeInTheDocument();
  });

  it('shows a review-failed spot with the age of its submission, not as fresh', async () => {
    // The failure moved `updatedAt`, but nobody ever confirmed the spot.
    serveSpot({ ...pendingSpot('REVIEW_FAILED'), ...agedInReview() });

    renderDetail();

    expect(await screen.findByText('Not reviewed in time')).toBeInTheDocument();
    expect(screen.getByText(/submitted 73d ago/)).toBeInTheDocument();
    expect(screen.queryByText('Fresh')).not.toBeInTheDocument();
    expect(screen.queryByText(/updated 1m ago/)).not.toBeInTheDocument();
  });

  it('keeps the freshness of a published spot on its last update', async () => {
    serveSpot({ ...pendingSpot('ACTIVE'), ...agedInReview(), expiresAt: new Date(Date.now() + DAY_MS).toISOString() });

    renderDetail();

    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    expect(screen.getByText(/updated 1m ago/)).toBeInTheDocument();
    expect(screen.queryByText(/submitted/)).not.toBeInTheDocument();
  });
});

/** Whatever changed a spot moves its `updatedAt`; only a live spot without a doubt is "fresh" (WM-9). */
const CHANGED_BUT_NOT_CONFIRMED: ReadonlyArray<[string, Partial<PublicSpot>]> = [
  ['taken', { status: 'FILLED' }],
  ['expired', { status: 'EXPIRED' }],
  ['warned', { status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' }],
  ['reported, from a server that sends no warning', { status: 'SUSPICIOUS' }],
  ['warned in a way this build does not know', { status: 'ACTIVE', communityWarning: 'LATER_VALUE' }],
];

describe('a spot that changed without being confirmed (WM-9)', () => {
  const changed = (change: Partial<PublicSpot>): PublicSpot => ({
    ...pendingSpot('ACTIVE'),
    ...agedInReview(),
    expiresAt: new Date(Date.now() + DAY_MS).toISOString(),
    ...change,
  });

  it.each(CHANGED_BUT_NOT_CONFIRMED)('is not called fresh on its page: %s', async (_, change) => {
    serveSpot(changed(change));

    renderDetail();

    expect(await screen.findByText(/updated 1m ago/)).toBeInTheDocument();
    expect(screen.queryByText('Fresh')).not.toBeInTheDocument();
    expect(screen.queryByText('verified')).not.toBeInTheDocument();
  });

  it.each(CHANGED_BUT_NOT_CONFIRMED)('is not called fresh in the list: %s', (_, change) => {
    renderWithProviders(<SpotResultCard spot={changed(change)} />);

    expect(screen.getByText(/updated 1m ago/)).toBeInTheDocument();
    expect(screen.queryByText(/Fresh/)).not.toBeInTheDocument();
    expect(screen.queryByText('verified')).not.toBeInTheDocument();
  });

  it.each(CHANGED_BUT_NOT_CONFIRMED)('has no check mark in the map sheet: %s', (_, change) => {
    renderWithProviders(
      <SelectedSpotPreview spot={{ ...changed(change), distanceMeters: null }} onClose={() => undefined} />,
    );

    expect(screen.getByText('1m ago')).toBeInTheDocument();
    expect(screen.queryByText('verified')).not.toBeInTheDocument();
  });

  it('keeps the word and the check mark for a live spot', () => {
    renderWithProviders(
      <>
        <SpotResultCard spot={changed({ communityWarning: null })} />
        <SelectedSpotPreview spot={{ ...changed({}), distanceMeters: null }} onClose={() => undefined} />
      </>,
    );

    expect(screen.getByText(/Fresh · updated 1m ago/)).toBeInTheDocument();
    expect(screen.getAllByText('verified')).toHaveLength(2);
  });
});

describe('SpotDetailPage terminal note', () => {
  // Every status that ends verification and claiming names itself in the note the way its
  // badge does, in the reader's language, never as the raw status code.
  const cases: ReadonlyArray<{ name: string; spot: PublicSpot; en: string; tr: string }> = [
    { name: 'FILLED', spot: pendingSpot('FILLED'), en: 'Filled', tr: 'Dolu' },
    { name: 'EXPIRED', spot: pendingSpot('EXPIRED'), en: 'Expired', tr: 'Süresi doldu' },
    {
      name: 'REJECTED',
      spot: { ...pendingSpot('REJECTED'), rejection: rejectedBy('AI_POLICY', 'INDOOR_SCENE') },
      en: 'Rejected',
      tr: 'Reddedildi',
    },
    {
      // The legacy policy migration keeps the REJECTED status but reads differently.
      name: 'REJECTED by the legacy policy migration',
      spot: {
        ...pendingSpot('REJECTED'),
        rejection: rejectedBy('SYSTEM_MIGRATION', 'LEGACY_POLICY_RESET'),
      },
      en: 'Rejected — System policy migration',
      tr: 'Reddedildi — Sistem politika geçişi',
    },
    {
      name: 'REVIEW_FAILED',
      spot: pendingSpot('REVIEW_FAILED'),
      en: 'Not reviewed in time',
      tr: 'Zamanında incelenemedi',
    },
  ];

  it.each(cases)('names a $name spot by its badge label in English', async ({ spot, en }) => {
    serveSpot(spot);

    renderDetail();

    expect(
      await screen.findByText(`Status: ${en}. This spot can no longer be verified or claimed.`),
    ).toBeInTheDocument();
  });

  it.each(cases)('names a $name spot by its badge label in Turkish', async ({ spot, tr }) => {
    await withLocale('tr');
    serveSpot(spot);

    renderDetail();

    expect(
      await screen.findByText(
        `Durum: ${tr}. Bu park yeri artık doğrulanamaz veya “Buraya park ettim” ile alınamaz.`,
      ),
    ).toBeInTheDocument();
  });
});

describe('MySpotsPage lifecycle consistency', () => {
  it('labels a spot the same way the detail page does', async () => {
    server.use(
      http.get(`${API_BASE}/parking/my-spots`, () =>
        HttpResponse.json([ownedSpot('REVIEW_FAILED')]),
      ),
    );

    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'] });

    // Same label the detail page renders for the same status — list and detail can never
    // disagree because both read the single status → visual map.
    expect(await screen.findByText('Not reviewed in time')).toBeInTheDocument();
  });

  // #808: the live test saw a months-old spot in review shown as "Yeni", then as the next age.
  it('shows a spot in review with the age of its submission, never as new', async () => {
    await withLocale('tr');
    const spot = { ...ownedSpot('PENDING_REVIEW'), ...agedInReview() };
    server.use(http.get(`${API_BASE}/parking/my-spots`, () => HttpResponse.json([spot])));

    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'] });

    expect(await screen.findByText(/73 gün önce paylaşıldı/)).toBeInTheDocument();
    expect(screen.queryByText(/Yeni|Az önce/)).not.toBeInTheDocument();
    expect(screen.queryByText(/güncellendi/)).not.toBeInTheDocument();
  });

  it('shows a review-failed spot with the age of its submission, never as new', async () => {
    await withLocale('tr');
    const spot = { ...ownedSpot('REVIEW_FAILED'), ...agedInReview() };
    server.use(http.get(`${API_BASE}/parking/my-spots`, () => HttpResponse.json([spot])));

    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'] });

    expect(await screen.findByText(/73 gün önce paylaşıldı/)).toBeInTheDocument();
    expect(screen.queryByText(/Yeni|Az önce/)).not.toBeInTheDocument();
    expect(screen.queryByText(/güncellendi/)).not.toBeInTheDocument();
  });
});
