import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { readMapLinkState } from '@/lib/mapSearchUrlState';
import type { SpotWithDistance } from '@/lib/spotDiscovery';
import { renderWithProviders } from '@/test/utils';
import { SelectedSpotPreview } from './SelectedSpotPreview';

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
