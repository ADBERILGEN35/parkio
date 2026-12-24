import { create } from 'zustand';

interface ClientUpdateState {
  /** The server refused this version of the app; the root layout then shows only the update page. */
  required: boolean;
  setRequired: (required: boolean) => void;
}

/** In memory only: a newer app, or a server that takes the rule back, starts without it. */
export const useClientUpdateStore = create<ClientUpdateState>((set) => ({
  required: false,
  setRequired: (required) => set({ required }),
}));
