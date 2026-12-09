import { ParkioApiError } from '@parkio/api-client';
import { beforeEach, describe, expect, it } from 'vitest';
import { initI18n } from '@/i18n';
import { apiErrorBody } from '@/test/server';
import { mapParkingReportError } from './errors';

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
});
