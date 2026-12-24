import { screen } from '@testing-library/react-native';
import type { ParkingSessionResponse } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ParkingSessionHistoryRow } from '../ParkingSessionHistoryRow';
import { formatTerminalSessionDuration, formatTerminalSessionStarted } from '../parkingHistoryModel';

const base: ParkingSessionResponse = {
  id: 'd431ad5a-f8ce-4be2-b4dc-248b47990b39',
  status: 'COMPLETED',
  parkingSource: 'COMMUNITY',
  startedAt: '2026-12-09T08:24:10Z',
  endedAt: '2026-12-09T08:35:35Z',
  latitude: 38.4192,
  longitude: 27.1287,
  estimatedFee: null,
  lastConfirmedAt: null,
  completionType: 'MANUAL',
};

function renderRow(session: ParkingSessionResponse) {
  return renderWithProviders(
    <ParkingSessionHistoryRow
      session={session}
      deleteDisabled={false}
      deleting={false}
      onDeletePress={jest.fn()}
      onOpenPlace={jest.fn()}
      onSharePlace={jest.fn()}
    />,
  );
}

/** A history row read "01:33 · Manuel · Manuel": a duration that looked like a time of day, unlabelled words. */
describe('parking history row', () => {
  it('writes a short duration with its units', () => {
    expect(formatTerminalSessionDuration('2026-12-09T08:00:00Z', '2026-12-09T08:01:33Z', 'tr')).toBe('1 dk 33 sn');
    expect(formatTerminalSessionDuration('2026-12-09T08:00:00Z', '2026-12-09T08:01:33Z', 'en')).toBe('1 min 33 s');
    expect(formatTerminalSessionDuration('2026-12-09T08:00:00Z', '2026-12-09T08:00:45Z', 'tr')).toBe('45 sn');
    expect(formatTerminalSessionDuration('2026-12-09T08:00:00Z', '2026-12-09T08:11:00Z', 'tr')).toBe('11 dk');
  });

  it('gives the start time, not only the day', () => {
    expect(formatTerminalSessionStarted('2026-12-09T08:24:10Z', 'tr')).toMatch(/09\.12\.2026.*\d{2}:\d{2}/);
  });

  it('says how a completed session started and ended', () => {
    renderRow(base);
    expect(screen.getByText('11 dk 25 sn · Topluluk yerinde · Elle bitirildi')).toBeTruthy();
  });

  it('does not repeat how a cancelled session ended', () => {
    renderRow({ ...base, status: 'CANCELLED', parkingSource: 'MANUAL', endedAt: '2026-12-09T08:25:43Z' });
    expect(screen.getByText('1 dk 33 sn · Elle başlatıldı')).toBeTruthy();
  });
});
