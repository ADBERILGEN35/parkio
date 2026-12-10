import type { CaseAboutMe } from '@parkio/types';
import { decisionSpotId, decisionTitle } from '@/features/moderation/appeal/decisionLabels';
import type { Translator } from '@/i18n/LocaleProvider';
import { tr, type TranslationKey } from '@/i18n/translations';

const t: Translator = (key: TranslationKey) => tr[key];

const spotRejection: CaseAboutMe = {
  id: '0b8f6c3a-0000-4000-8000-0000000000e2',
  reason: 'NOT_A_PARKING_SPOT',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-12-01T10:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: '0b8f6c3a-0000-4000-8000-0000000000f1',
  appealDeadline: '2026-12-31T10:00:00Z',
};

/**
 * `targetType` is an open string (C2): a target this build does not know (a newer server) is named
 * in general words, never as a decision about the account or a spot (web: #981).
 */
describe('decision labels', () => {
  it('names a spot decision as one', () => {
    expect(decisionTitle(spotRejection, t)).toBe(tr['reports.spotDecision.REJECT']);
    expect(decisionSpotId(spotRejection)).toBe(spotRejection.spotId);
  });

  it('reads an item without a target (an older server) as a decision about the account', () => {
    const item: CaseAboutMe = { ...spotRejection, targetType: undefined, spotId: undefined, resolutionAction: 'SUSPEND_USER' };

    expect(decisionTitle(item, t)).toBe(tr['reports.decision.SUSPEND_USER']);
  });

  it('names a decision about a target this build does not know in general words', () => {
    const item: CaseAboutMe = { ...spotRejection, targetType: 'PARKING_SESSION' };

    expect(decisionTitle(item, t)).toBe(tr['reports.decision.unknown']);
    expect(decisionTitle({ ...item, resolutionAction: 'SUSPEND_USER' }, t)).toBe(tr['reports.decision.unknown']);
    expect(decisionSpotId(item)).toBeNull();
  });

  it('names a spot decision with an action that is not one about a spot in general words', () => {
    expect(decisionTitle({ ...spotRejection, resolutionAction: 'SUSPEND_USER' }, t)).toBe(tr['reports.decision.unknown']);
  });
});
