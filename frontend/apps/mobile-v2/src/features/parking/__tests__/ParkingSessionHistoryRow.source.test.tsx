import { screen } from '@testing-library/react-native';
import type { ParkingSessionResponse } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ParkingSessionHistoryRow } from '../ParkingSessionHistoryRow';

function session(parkingSource: string): ParkingSessionResponse {
  return {
    id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
    status: 'COMPLETED',
    parkingSource,
    startedAt: '2026-12-09T10:00:00Z',
    endedAt: '2026-12-09T10:30:00Z',
    latitude: 38.42,
    longitude: 27.13,
    estimatedFee: null,
    lastConfirmedAt: '2026-12-09T10:00:00Z',
    completionType: 'AUTO',
  } as unknown as ParkingSessionResponse;
}

function renderRow(source: string) {
  renderWithProviders(
    <ParkingSessionHistoryRow
      session={session(source)}
      deleteDisabled={false}
      deleting={false}
      onDeletePress={jest.fn()}
      onOpenPlace={jest.fn()}
      onSharePlace={jest.fn()}
    />,
  );
}

describe('parking history row: how the session started', () => {
  it.each([
    ['FACILITY', 'parkingSession.history.source.facility'],
    ['CURB', 'parkingSession.history.source.curb'],
    ['COMMUNITY', 'parkingSession.history.source.community'],
    ['MANUAL', 'parkingSession.history.source.manual'],
  ] as const)('names %s by its own label', (source, key) => {
    renderRow(source);
    expect(screen.getByText(new RegExp(tr[key]))).toBeTruthy();
  });

  it('does not call a source it does not know "manual"', () => {
    renderRow('SOMETHING_NEW');
    expect(screen.queryByText(new RegExp(tr['parkingSession.history.source.manual']))).toBeNull();
  });
});
