import { ParkioApiError } from '@parkio/api-client';
import { beforeEach, describe, expect, it } from 'vitest';
import { initI18n } from '@/i18n';
import { apiErrorBody } from '@/test/server';
import { mapParkingActionError, mapParkingReportError, mapWithdrawalError } from './errors';

describe('mapParkingReportError', () => {
  beforeEach(async () => {
    await initI18n('en');
  });

  it('explains a refused report of the reporter own spot', () => {
    const refused = new ParkioApiError(403, apiErrorBody('FORBIDDEN', 'You cannot report a spot you shared.'));
    expect(mapParkingReportError(refused)).toBe('You shared this spot, so you cannot report it.');
  });

  it('says a spot that is gone is gone', () => {
    const gone = new ParkioApiError(404, apiErrorBody('SPOT_NOT_FOUND', 'Spot not found'));
    expect(mapParkingReportError(gone)).toBe('This spot was not found — it may have expired or been removed.');
  });

  it('says that the time to report an ended spot is over', () => {
    const late = new ParkioApiError(409, apiErrorBody('SPOT_REPORT_WINDOW_CLOSED', 'Too late'));
    expect(mapParkingReportError(late)).toBe('This spot ended too long ago to be reported.');
  });
});

describe('mapParkingActionError', () => {
  beforeEach(async () => {
    await initI18n('en');
  });

  const refused = (status: number, code: string) =>
    mapParkingActionError(new ParkioApiError(status, apiErrorBody(code, 'Internal text')));

  it('puts every expected refusal in a sentence', () => {
    expect(refused(404, 'SPOT_NOT_FOUND')).toBe('This spot was not found — it may have expired or been removed.');
    expect(refused(409, 'ALREADY_VERIFIED')).toBe('You have already verified this spot.');
    expect(refused(409, 'ACTIVE_PARKING_SESSION_EXISTS')).toMatch(/^You already have an active parking session/);
    expect(refused(403, 'OWNER_CANNOT_VERIFY')).toBe('You cannot verify or claim a spot you shared. Other drivers do that.');
    expect(refused(403, 'OWNER_CANNOT_CLAIM')).toBe('You cannot verify or claim a spot you shared. Other drivers do that.');
  });

  it('does not call a spot unavailable because the same request is still running', () => {
    expect(refused(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS')).toBe(
      'Your request is still being processed. Please wait a moment.',
    );
    expect(refused(409, 'SPOT_NOT_CLAIMABLE')).toBe('This spot is no longer available for this action.');
  });

  it('says how long to wait after too many claims, or only to wait when the server names no time', () => {
    const body = apiErrorBody('CLAIM_LIMIT_REACHED', 'Internal text');
    expect(mapParkingActionError(new ParkioApiError(429, body, { retryAfterMs: 2_400_000 }))).toBe(
      'You have claimed too many spots in a short time. Wait 40 minutes before trying again.',
    );
    expect(refused(429, 'CLAIM_LIMIT_REACHED')).toMatch(/^You have claimed too many spots in a short time\. .+\.$/);
  });
});

describe('mapWithdrawalError', () => {
  beforeEach(async () => {
    await initI18n('en');
  });

  const refused = (status: number, code: string) =>
    mapWithdrawalError(new ParkioApiError(status, apiErrorBody(code, 'Internal text')));

  it('says what to do by the reason, not by the status', () => {
    expect(refused(404, 'SPOT_NOT_FOUND')).toMatch(/^This listing is no longer in your account\./);
    expect(refused(409, 'SPOT_EXPIRED')).toMatch(/^Your listing expired in the meantime\./);
    expect(refused(409, 'SPOT_NOT_WITHDRAWABLE')).toMatch(/^Your listing changed in the meantime/);
    // Another refusal says nothing about the listing.
    expect(refused(409, 'CONFLICT')).toBeNull();
    expect(refused(403, 'FORBIDDEN')).toBeNull();
  });

  it('does not say that the listing is gone when an older server does not know the command', () => {
    expect(refused(404, 'NOT_FOUND')).toBe('Withdrawing is not available right now. Try again a little later.');
    expect(refused(405, 'METHOD_NOT_ALLOWED')).toBe('Withdrawing is not available right now. Try again a little later.');
  });
});
