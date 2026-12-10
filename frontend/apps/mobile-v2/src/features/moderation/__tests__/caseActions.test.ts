import { caseActionsFor } from '../caseActions';

/** The pairs moderation-service accepts; any other pair is refused with INVALID_CASE_STATE. */
describe('caseActionsFor', () => {
  it('gives a spot case the content decisions only, without the retired MARK_RISKY', () => {
    expect(caseActionsFor(['MODERATOR'], 'PARKING_SPOT')).toEqual(['APPROVE', 'REJECT']);
    expect(caseActionsFor(['ADMIN'], 'PARKING_SPOT')).toEqual(['APPROVE', 'REJECT']);
  });

  it('gives a photo case the dismissal only', () => {
    expect(caseActionsFor(['MODERATOR'], 'MEDIA')).toEqual(['APPROVE']);
    expect(caseActionsFor(['SUPER_ADMIN'], 'MEDIA')).toEqual(['APPROVE']);
  });

  it('gives an account case the account actions, for admins only', () => {
    expect(caseActionsFor(['MODERATOR'], 'USER')).toEqual(['APPROVE']);
    expect(caseActionsFor(['ADMIN'], 'USER')).toEqual([
      'APPROVE',
      'REDUCE_TRUST',
      'DEDUCT_POINTS',
      'SUSPEND_USER',
      'RESTORE_USER',
    ]);
  });
});
