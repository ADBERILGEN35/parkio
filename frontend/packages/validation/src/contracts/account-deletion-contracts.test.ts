import { describe, expect, it } from 'vitest';
import { accountDeletionStateResponseSchema } from './account-deletion';

describe('account deletion state', () => {
  it('reads an account without a deletion request', () => {
    expect(accountDeletionStateResponseSchema.parse({ erasureRequestId: null, status: 'NONE' })).toEqual({
      erasureRequestId: null,
      status: 'NONE',
    });
  });

  it('reads the answer to a deletion request', () => {
    const state = { erasureRequestId: '00000000-0000-4000-8000-000000000002', status: 'IN_PROGRESS' };

    expect(accountDeletionStateResponseSchema.parse(state)).toEqual(state);
  });
});
