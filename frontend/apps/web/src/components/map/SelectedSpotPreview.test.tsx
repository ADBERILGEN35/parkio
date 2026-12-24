import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { readMapLinkState } from '@/lib/mapSearchUrlState';
import type { SpotWithDistance } from '@/lib/spotDiscovery';
import { trackNavigationStarted } from '@/services/spaTelemetry';
import { renderWithProviders } from '@/test/utils';
import { SelectedSpotPreview } from './SelectedSpotPreview';

vi.mock('@/services/spaTelemetry', { spy: true });

const spot: SpotWithDistance = {
  id: '0b8f6c3a-0000-0000-0000-000000000010',
  mediaId: '0b8f6c3a-0000-0000-0000-000000000011',
  latitude: 41.51,
  longitude: 29.51,
  addressText: 'Stub Address 7',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2026-06-11T12:00:00Z',
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  distanceMeters: 320,
};

function SpotPageProbe() {
  const { distanceMeters } = readMapLinkState(useLocation().state);
  return <p>{`handed over: ${distanceMeters}`}</p>;
}

describe('the way to the spot (PG-1)', () => {
  it('opens the position of a live spot of another driver in a map, and counts the start', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderWithProviders(<SelectedSpotPreview spot={{ ...spot, viewerOwnsSpot: false }} onClose={vi.fn()} />);

    await userEvent.setup().click(screen.getByRole('button', { name: /^Directions/ }));

    expect(open).toHaveBeenCalledExactlyOnceWith(
      'https://www.openstreetmap.org/?mlat=41.51&mlon=29.51#map=18/41.51/29.51',
      '_blank',
      'noopener,noreferrer',
    );
    expect(trackNavigationStarted).toHaveBeenCalledExactlyOnceWith('COMMUNITY_SPOT');
    open.mockRestore();
  });

  it.each([
    ['the own spot', { viewerOwnsSpot: true }],
    ['a taken spot', { status: 'FILLED' as const }],
    ['an expired spot', { status: 'EXPIRED' as const }],
    ['a reported spot that left the map', { status: 'SUSPICIOUS' as const, communityWarning: null }],
  ])('does not offer it for %s', (_, change) => {
    renderWithProviders(<SelectedSpotPreview spot={{ ...spot, ...change }} onClose={vi.fn()} />);

    expect(screen.getByRole('link', { name: /view spot details/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /directions/i })).not.toBeInTheDocument();
  });
});

describe('SelectedSpotPreview', () => {
  const inTwoHours = () => new Date(Date.now() + 2 * 3_600_000 + 30_000).toISOString();

  it('shows the community warning of a spot that is still listed, with its remaining time', () => {
    renderWithProviders(
      <SelectedSpotPreview
        spot={{ ...spot, status: 'SUSPICIOUS', communityWarning: 'REPORTED_RISKY', expiresAt: inTwoHours() }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('A driver reported a problem with this spot. Check before you park.')).toBeInTheDocument();
    expect(screen.getByText(/2h left/)).toBeInTheDocument();
  });

  it.each([
    ['a taken spot', { status: 'FILLED' as const, expiresAt: inTwoHours() }],
    ['a spot without an end', { expiresAt: null }],
  ])('counts nothing down on %s', (_, change) => {
    renderWithProviders(<SelectedSpotPreview spot={{ ...spot, ...change }} onClose={vi.fn()} />);

    expect(screen.getByText('Street parking')).toBeInTheDocument();
    expect(screen.queryByText(/left|—/)).not.toBeInTheDocument();
  });

  it('hands its distance over to the spot page, as the result card does (VWB-01)', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/map" element={<SelectedSpotPreview spot={{ ...spot, distanceMeters: 191 }} onClose={vi.fn()} />} />
        <Route path="/spots/:spotId" element={<SpotPageProbe />} />
      </Routes>,
      { initialEntries: ['/map'] },
    );

    await userEvent.setup().click(screen.getByRole('link', { name: /view spot details/i }));
    expect(await screen.findByText('handed over: 191')).toBeInTheDocument();
  });
});
