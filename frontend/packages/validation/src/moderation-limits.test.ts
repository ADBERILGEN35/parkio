import { describe, expect, it } from 'vitest';
import { createReportRequestSchema, createAppealRequestSchema } from './contracts/moderation';
import { createAppealSchema, reportSpotFormSchema } from './moderation';

const CASE_ID = '00000000-0000-4000-8000-000000000001';

describe('moderation text limits match the 1000 characters the server stores', () => {
  it('accepts a 1000-character report description and refuses 1001', () => {
    const form = (description: string) =>
      reportSpotFormSchema.safeParse({ reason: 'WRONG_LOCATION', description }).success;
    expect(form('a'.repeat(1000))).toBe(true);
    expect(form('a'.repeat(1001))).toBe(false);
    const request = (description: string) =>
      createReportRequestSchema.safeParse({
        targetType: 'PARKING_SPOT',
        targetId: CASE_ID,
        reason: 'WRONG_LOCATION',
        description,
      }).success;
    expect(request('a'.repeat(1000))).toBe(true);
    expect(request('a'.repeat(1001))).toBe(false);
  });

  it('accepts a 1000-character appeal note and refuses 1001', () => {
    expect(createAppealSchema.safeParse({ caseId: CASE_ID, note: 'a'.repeat(1000) }).success).toBe(true);
    expect(createAppealSchema.safeParse({ caseId: CASE_ID, note: 'a'.repeat(1001) }).success).toBe(false);
    expect(createAppealRequestSchema.safeParse({ caseId: CASE_ID, note: 'a'.repeat(1000) }).success).toBe(
      true,
    );
    expect(createAppealRequestSchema.safeParse({ caseId: CASE_ID, note: 'a'.repeat(1001) }).success).toBe(
      false,
    );
  });
});
