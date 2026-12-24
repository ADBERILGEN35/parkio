import type { AppNotification, PublicSpot, Spot } from '@parkio/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { formatInstant } from '@/lib/format';
import { renderWithProviders, withLocale } from '@/test/utils';
import { NotificationItemCard, MarkReadButton } from './NotificationItemCard';
import { ProductCard, ProductCardButton } from './ProductCard';
import { SpotResultCard } from './SpotResultCard';

const publicSpot: PublicSpot = {
  id: '0b8f6c3a-0000-0000-0000-000000000010',
  mediaId: '0b8f6c3a-0000-0000-0000-000000000011',
  latitude: 41.01,
  longitude: 28.97,
  addressText: '12 Curb Lane',
  description: 'Shaded street spot',
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2026-06-13T12:00:00Z',
  createdAt: '2026-06-13T10:00:00Z',
  updatedAt: '2026-06-13T10:00:00Z',
};

const ownerSpot: Spot = {
  ...publicSpot,
  ownerUserId: '0b8f6c3a-0000-0000-0000-000000000020',
  confidenceScore: 80,
  verificationCount: 2,
  filledReportCount: 0,
};

const unreadNotification: AppNotification = {
  id: 'n-unread',
  type: 'POINT_EARNED',
  channel: 'IN_APP',
  title: 'You earned points',
  body: 'Your spot was verified.',
  metadata: {},
  status: 'SENT',
  createdAt: '2026-06-11T09:00:00Z',
  readAt: null,
};

const readNotification: AppNotification = {
  ...unreadNotification,
  id: 'n-read',
  title: 'Welcome to Parkio',
  status: 'READ',
  readAt: '2026-06-11T10:30:00Z',
};

/** Feeds SpotResultCard a clock the test advances, as MapPage's ticking clock does. */
function TickingSpotResultCard({ spot, startMs }: { spot: PublicSpot; startMs: number }) {
  const [nowMs, setNowMs] = useState(startMs);
  return (
    <>
      <button type="button" onClick={() => setNowMs((value) => value + 2 * 60_000)}>
        advance two minutes
      </button>
      <SpotResultCard spot={spot} nowMs={nowMs} />
    </>
  );
}

describe('product card components', () => {
  it('applies selected and interactive states consistently', () => {
    render(
      <div>
        <ProductCard selected data-testid="selected-card">
          Selected
        </ProductCard>
        <ProductCardButton selected>Active row</ProductCardButton>
      </div>,
    );

    expect(screen.getByTestId('selected-card')).toHaveClass('border-primary');
    expect(screen.getByRole('button', { name: 'Active row' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('renders spot result cards from real public fields only by default', () => {
    renderWithProviders(<SpotResultCard spot={publicSpot} />);

    expect(screen.getByRole('link', { name: '12 Curb Lane' })).toHaveAttribute(
      'href',
      `/spots/${publicSpot.id}`,
    );
    expect(screen.getByText('Shaded street spot')).toBeInTheDocument();
    expect(screen.getByText('Sedan')).toBeInTheDocument();
    expect(screen.getByText('Street parking')).toBeInTheDocument();
    expect(screen.queryByText(/Confidence/)).not.toBeInTheDocument();
    expect(screen.queryByText(/verifications/)).not.toBeInTheDocument();
  });

  it.each([
    ['the address', '12 Curb Lane'],
    ['the details button', 'View details'],
  ])('hands the map search to the spot page from %s of a map list card', (_, name) => {
    const { router } = renderWithProviders(
      <SpotResultCard
        spot={publicSpot}
        onSelect={() => undefined}
        distanceMeters={420}
        mapSearch="?lat=38.46&lng=27.21&place=Bornova&spot=x"
      />,
    );
    const link = screen.getByRole('link', { name });
    expect(link).toHaveAttribute('href', `/spots/${publicSpot.id}`);

    fireEvent.click(link);

    expect(router.state.location.pathname).toBe(`/spots/${publicSpot.id}`);
    expect(router.state.location.state).toEqual({
      mapSearch: '?lat=38.46&lng=27.21&place=Bornova&spot=x',
      distanceMeters: 420,
    });
  });

  it('hands no map search from a card outside the map lists', () => {
    const { router } = renderWithProviders(<SpotResultCard spot={publicSpot} />, {
      initialEntries: ['/my-spots?lat=1'],
    });

    fireEvent.click(screen.getByRole('link', { name: '12 Curb Lane' }));

    expect(router.state.location.pathname).toBe(`/spots/${publicSpot.id}`);
    expect(router.state.location.state ?? null).toBeNull();
  });

  it('renders vehicle compatibility only from the saved vehicle profile and spot fit fields', () => {
    renderWithProviders(
      <div>
        <SpotResultCard spot={publicSpot} userVehicleType="SEDAN" />
        <SpotResultCard
          spot={{ ...publicSpot, id: 'suv-only', addressText: 'SUV Bay', suitableVehicleTypes: ['SUV'] }}
          userVehicleType="SEDAN"
        />
      </div>,
    );

    expect(screen.getByText('Fits your vehicle')).toBeInTheDocument();
    expect(screen.getByText('Not listed for Sedan')).toBeInTheDocument();
  });

  // #811: the profile and the spot use two vocabularies; the shared mapping in @parkio/types
  // decides the badge (SMALL_CAR ↔ HATCHBACK, a truck fits only a spot marked All vehicles).
  it('judges vehicle fit through the shared profile-to-spot mapping (#811)', () => {
    renderWithProviders(
      <div>
        <SpotResultCard
          spot={{ ...publicSpot, id: 'hatch', addressText: 'Hatch Bay', suitableVehicleTypes: ['HATCHBACK'] }}
          userVehicleType="SMALL_CAR"
        />
        <SpotResultCard
          spot={{ ...publicSpot, id: 'van', addressText: 'Van Bay', suitableVehicleTypes: ['VAN', 'SUV'] }}
          userVehicleType="TRUCK"
        />
        <SpotResultCard
          spot={{ ...publicSpot, id: 'any', addressText: 'Open Bay', suitableVehicleTypes: ['ANY'] }}
          userVehicleType="TRUCK"
        />
      </div>,
    );

    expect(
      screen.getAllByText(/^(Fits your vehicle|Not listed for .+)$/).map((badge) => badge.lastChild?.textContent),
    ).toEqual(['Fits your vehicle', 'Not listed for Truck', 'Fits your vehicle']);
  });

  it('ticks the remaining time from the clock it is given (#669)', () => {
    const startMs = Date.parse('2026-11-30T10:00:00Z');
    vi.setSystemTime(startMs);
    try {
      renderWithProviders(
        <TickingSpotResultCard
          spot={{ ...publicSpot, expiresAt: '2026-11-30T10:05:30Z', updatedAt: '2026-11-30T09:59:00Z' }}
          startMs={startMs}
        />,
      );
      expect(screen.getByText(/5m left/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'advance two minutes' }));
      expect(screen.getByText(/3m left/)).toBeInTheDocument();
      expect(screen.queryByText(/5m left/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // AY-2: "Yakın" stood beside the distance and read as "near".
  it('says of a spot updated 15 minutes ago when that was, in words that name no distance', async () => {
    await withLocale('tr');
    renderWithProviders(
      <SpotResultCard
        spot={publicSpot}
        distanceMeters={900}
        nowMs={Date.parse(publicSpot.updatedAt) + 15 * 60_000}
      />,
    );

    expect(screen.getByText('900 m')).toBeInTheDocument();
    expect(screen.getByText(/güncellendi/)).toHaveTextContent(/Az önce · 15 .*güncellendi$/);
    expect(screen.queryByText(/yakın/i)).not.toBeInTheDocument();
  });

  it('shows the community warning and keeps counting down while the spot is listed', () => {
    renderWithProviders(
      <SpotResultCard
        spot={{
          ...publicSpot,
          status: 'SUSPICIOUS',
          communityWarning: 'MAYBE_TAKEN',
          expiresAt: new Date(Date.now() + 5 * 60_000 + 30_000).toISOString(),
        }}
      />,
    );

    expect(screen.getByText('A driver reported that this spot may be taken.')).toBeInTheDocument();
    expect(screen.getByText(/5m left/)).toBeInTheDocument();
  });

  it.each(['FILLED', 'EXPIRED', 'REJECTED', 'SUSPICIOUS'] as const)(
    'counts nothing down on a %s spot, whose stored end stays in the answer',
    (status) => {
      renderWithProviders(
        <SpotResultCard
          spot={{
            ...publicSpot,
            status,
            communityWarning: null,
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          }}
        />,
      );

      expect(screen.getByRole('link', { name: '12 Curb Lane' })).toBeInTheDocument();
      expect(screen.queryByText(/left/)).not.toBeInTheDocument();
    },
  );

  it('keeps the remaining time of a reported spot for its owner, whose answer carries no warning', () => {
    renderWithProviders(
      <SpotResultCard
        spot={{ ...ownerSpot, status: 'SUSPICIOUS', expiresAt: new Date(Date.now() + 5.5 * 60_000).toISOString() }}
        showOwnerMetrics
      />,
    );

    expect(screen.getByText(/5m left/)).toBeInTheDocument();
  });

  it('shows a confidence share as a percentage', () => {
    renderWithProviders(<SpotResultCard spot={{ ...ownerSpot, confidenceScore: 0.6 } as Spot} showOwnerMetrics />);

    expect(screen.getByText('Confidence 60%')).toBeInTheDocument();
  });

  it('renders owner spot metrics only when requested and available', () => {
    renderWithProviders(<SpotResultCard spot={ownerSpot} showOwnerMetrics />);

    expect(screen.getByText('2 verifications')).toBeInTheDocument();
    expect(screen.getByText('Confidence 80')).toBeInTheDocument();
  });

  it('distinguishes unread and read notification rows', () => {
    render(
      <ul>
        <NotificationItemCard
          notification={unreadNotification}
          action={<MarkReadButton onClick={() => undefined} pending={false} />}
        />
        <NotificationItemCard notification={readNotification} />
      </ul>,
    );

    expect(screen.getByText('You earned points').closest('li')).toHaveClass('border-l-4');
    expect(screen.getByRole('button', { name: 'Mark as read' })).not.toHaveAttribute('aria-disabled');
    const readRow = screen.getByText('Welcome to Parkio').closest('li');
    expect(readRow).not.toHaveClass('border-l-4');
    // formatInstant shows local time; assert via the same helper so the
    // expectation is stable across CI and developer locales/timezones.
    expect(readRow).toHaveTextContent(`Read ${formatInstant(readNotification.readAt!)}`);
  });
});
