import { createIdempotencyKey } from '@parkio/api-client';

/**
 * One idempotency key per request body of a draft, as on web (#719, web since #676). Every body
 * the draft has sent keeps its key, so a create whose response was lost is replayed by the server
 * instead of duplicated: on a plain retry, and also after an edit that is reverted (the server may
 * have committed the earlier body). An edited body gets a new key, so it is never refused as
 * IDEMPOTENCY_KEY_CONFLICT. `reset` forgets all keys after a success.
 */
export interface DraftIdempotencyKey {
  keyFor(request: unknown): string;
  reset(): void;
}

export function createDraftIdempotencyKey(): DraftIdempotencyKey {
  let keys = new Map<string, string>();
  return {
    keyFor(request) {
      const fingerprint = JSON.stringify(request);
      let key = keys.get(fingerprint);
      if (key === undefined) {
        key = createIdempotencyKey();
        keys.set(fingerprint, key);
      }
      return key;
    },
    reset() {
      keys = new Map();
    },
  };
}
