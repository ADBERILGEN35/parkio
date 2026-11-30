import { createIdempotencyKey } from '@parkio/api-client';

/**
 * One idempotency key per draft (#676). A retry of an unchanged request reuses the key, so a
 * create whose response was lost is replayed by the server instead of creating a duplicate.
 * An edit changes the request and gets a new key; `reset` drops the key after a success.
 */
export interface DraftIdempotencyKey {
  keyFor(request: unknown): string;
  reset(): void;
}

export function createDraftIdempotencyKey(): DraftIdempotencyKey {
  let current: { key: string; request: string } | null = null;
  return {
    keyFor(request) {
      const fingerprint = JSON.stringify(request);
      if (current?.request !== fingerprint) {
        current = { key: createIdempotencyKey(), request: fingerprint };
      }
      return current.key;
    },
    reset() {
      current = null;
    },
  };
}
