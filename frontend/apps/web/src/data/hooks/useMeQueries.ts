import type { SmartReturnSettings } from '@parkio/types';
import { localDayKey, smartReturnSettingsOnDay } from '@parkio/validation';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import {
  myPreferencesLocaleBootstrapQueryOptions,
  myPreferencesQueryOptions,
  myProfileQueryOptions,
  mySmartReturnQueryOptions,
  myStatsQueryOptions,
  myVehicleQueryOptions,
} from '../query-options/me';

export function useMyProfileQuery() {
  const sdk = useParkioSdk();
  return useQuery(myProfileQueryOptions(sdk));
}

export function useMyStatsQuery() {
  const sdk = useParkioSdk();
  return useQuery(myStatsQueryOptions(sdk));
}

export function useMyVehicleQuery(options?: { enabled?: boolean; staleTime?: number }) {
  const sdk = useParkioSdk();
  return useQuery({
    ...myVehicleQueryOptions(sdk),
    enabled: options?.enabled ?? true,
    ...(options?.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
  });
}

export function useMyPreferencesQuery(options?: { enabled?: boolean }) {
  const sdk = useParkioSdk();
  return useQuery({ ...myPreferencesQueryOptions(sdk), enabled: options?.enabled ?? true });
}

export function useMyPreferencesLocaleBootstrapQuery(options?: { enabled?: boolean }) {
  const sdk = useParkioSdk();
  return useQuery({
    ...myPreferencesLocaleBootstrapQueryOptions(sdk),
    enabled: options?.enabled ?? true,
  });
}

export function useMySmartReturnQuery(options?: { enabled?: boolean; staleTime?: number }) {
  const sdk = useParkioSdk();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  return useQuery({
    ...mySmartReturnQueryOptions(sdk),
    enabled: (options?.enabled ?? true) && isAuthenticated,
    ...(options?.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
  });
}

/**
 * Smart Return settings with today's state as of the device-local day, for the today card: an
 * answer or plan of an earlier day reads as not answered, also from a cached response and on a
 * page left open past midnight (#717). The map reads only the home area and keeps
 * {@link useMySmartReturnQuery}, so the rollover never moves it.
 */
export function useMySmartReturnTodayQuery() {
  const sdk = useParkioSdk();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const today = useLocalDayKey();
  const select = useCallback(
    (settings: SmartReturnSettings) => smartReturnSettingsOnDay(settings, today),
    [today],
  );
  return useQuery({ ...mySmartReturnQueryOptions(sdk), enabled: isAuthenticated, select });
}

/** The device-local day ("YYYY-MM-DD"), read again at each local midnight. */
function useLocalDayKey(): string {
  const [wakeUps, setWakeUps] = useState(0);
  const today = localDayKey(new Date());
  useEffect(() => {
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = setTimeout(() => setWakeUps((n) => n + 1), nextMidnight.getTime() - now.getTime());
    return () => clearTimeout(timer);
  }, [today, wakeUps]);
  return today;
}
