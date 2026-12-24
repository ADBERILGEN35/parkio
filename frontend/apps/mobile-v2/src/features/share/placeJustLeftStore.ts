import { create } from 'zustand';
import type { DraftLocation } from './state/shareDraftStore';

/** After this the place is most likely taken again, and the driver far away. */
export const PLACE_JUST_LEFT_MS = 5 * 60_000;

interface PlaceJustLeftState {
  /**
   * Where the driver was parked until they pressed "I left". In memory only, and never in a log: it goes into a
   * share when the driver starts one with it, and is forgotten otherwise.
   */
  place: { at: DraftLocation; leftAt: number } | null;
  /** Does nothing when the parking ended so late that the offer is over already. */
  offer: (at: DraftLocation, leftAt: number) => void;
  forget: () => void;
}

export const usePlaceJustLeftStore = create<PlaceJustLeftState>((set) => ({
  place: null,
  offer: ({ latitude, longitude }, leftAt) => {
    if (Date.now() - leftAt < PLACE_JUST_LEFT_MS) set({ place: { at: { latitude, longitude }, leftAt } });
  },
  forget: () => set({ place: null }),
}));
