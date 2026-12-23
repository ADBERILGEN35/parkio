import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isParkioApiError } from '@parkio/api-client';
import type { CreateSpotRequest, Spot } from '@parkio/types';
import { parkingKeys } from '@/data/keys';
import { parkingApi } from '@/services/api';
import { createDraftIdempotencyKey } from './draftIdempotencyKey';
import { useShareDraftStore } from './state/shareDraftStore';
import { deleteDraftPhoto } from './prepareImage';

/** MEDIA_NOT_READY retry policy: the ClamAV scan almost always wins this race. */
const MEDIA_RETRY_ATTEMPTS = 4;
const MEDIA_RETRY_DELAY_MS = 2500;

export type PublishPhase = 'idle' | 'publishing' | 'waitingMedia';

/**
 * Builds the CreateSpotRequest from the draft and publishes it. One
 * idempotency key per request body (retries are dedupe-safe, and an edit after a
 * lost response is not refused as a conflict), a bounded retry loop absorbs the
 * media-scan race, and on success the draft is cleared while the created spot is
 * handed back for the success screen.
 */
export function useCreateSpot() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<PublishPhase>('idle');
  const [draftKeys] = useState(createDraftIdempotencyKey);
  const mountedRef = useRef(true);
  const delayAbortRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const delayRejectRef = useRef<((reason?: unknown) => void) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (delayAbortRef.current !== null) {
        clearTimeout(delayAbortRef.current);
        delayAbortRef.current = null;
      }
      if (delayRejectRef.current) {
        delayRejectRef.current(new Error('unmounted'));
        delayRejectRef.current = null;
      }
    };
  }, []);

  /** `null`: published, but the draft it came from was given up meanwhile; nothing here belongs to it. */
  const publish = useCallback(async (): Promise<Spot | null> => {
    const draft = useShareDraftStore.getState();
    if (!draft.mediaId || !draft.location || !draft.legalStatus) {
      throw new Error('draft-incomplete');
    }

    const address = draft.addressText.trim();
    const description = draft.description.trim();
    const request: CreateSpotRequest = {
      mediaId: draft.mediaId,
      latitude: draft.location.latitude,
      longitude: draft.location.longitude,
      ...(address ? { addressText: address.slice(0, 512) } : {}),
      ...(description ? { description: description.slice(0, 1000) } : {}),
      manualLocationEdited: draft.manualLocationEdited,
      suitableVehicleTypes: draft.vehicleTypes.length > 0 ? draft.vehicleTypes : ['ANY'],
      parkingContext: draft.parkingContext,
      legalStatus: draft.legalStatus,
      ...(draft.violationReasons.length > 0 ? { violationReasons: draft.violationReasons } : {}),
    };
    const idempotencyKey = draftKeys.keyFor(request);

    setPhase('publishing');
    try {
      let attempt = 0;
      // Bounded loop: only MEDIA_NOT_READY re-enters.
      for (;;) {
        try {
          const spot = await parkingApi.createParkingSpot(request, idempotencyKey);
          draftKeys.reset();
          // Draft is spent — clear storage and the persisted photo copy. Not when it was given up
          // while this ran: the draft and the photo there now are another share's (MM-1).
          const ownDraft = useShareDraftStore.getState().isGenerationCurrent(draft.generation);
          if (ownDraft) {
            useShareDraftStore.getState().reset();
            deleteDraftPhoto();
          }
          void queryClient.invalidateQueries({ queryKey: parkingKeys.mySpots() });
          void queryClient.invalidateQueries({ queryKey: parkingKeys.nearbyRoot() });
          return ownDraft ? spot : null;
        } catch (error) {
          const mediaRace =
            isParkioApiError(error) && error.code === 'MEDIA_NOT_READY' && attempt < MEDIA_RETRY_ATTEMPTS;
          if (!mediaRace) {
            throw error;
          }
          attempt += 1;
          if (!mountedRef.current) {
            throw error;
          }
          setPhase('waitingMedia');
          await new Promise<void>((resolve, reject) => {
            delayRejectRef.current = reject;
            delayAbortRef.current = setTimeout(() => {
              delayAbortRef.current = null;
              delayRejectRef.current = null;
              if (!mountedRef.current) {
                reject(error);
                return;
              }
              resolve();
            }, MEDIA_RETRY_DELAY_MS);
          });
          setPhase('publishing');
        }
      }
    } finally {
      if (mountedRef.current) {
        setPhase('idle');
      }
    }
  }, [draftKeys, queryClient]);

  return { publish, phase };
}
