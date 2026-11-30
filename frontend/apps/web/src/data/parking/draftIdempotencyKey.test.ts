import { describe, expect, it } from 'vitest';
import { createDraftIdempotencyKey } from './draftIdempotencyKey';

const request = { mediaId: 'media-1', latitude: 41.01, longitude: 29.02, legalStatus: 'LEGAL' };

describe('createDraftIdempotencyKey (#676)', () => {
  it('reuses one key while the request is unchanged', () => {
    const draft = createDraftIdempotencyKey();
    const first = draft.keyFor(request);

    expect(draft.keyFor({ ...request })).toBe(first);
    expect(first.length).toBeGreaterThanOrEqual(8);
  });

  it('starts a new key when the draft is edited', () => {
    const draft = createDraftIdempotencyKey();
    const first = draft.keyFor(request);

    expect(draft.keyFor({ ...request, description: 'Near the gate' })).not.toBe(first);
  });

  it('starts a new key after a success, even for the same request', () => {
    const draft = createDraftIdempotencyKey();
    const first = draft.keyFor(request);
    draft.reset();

    expect(draft.keyFor(request)).not.toBe(first);
  });
});
