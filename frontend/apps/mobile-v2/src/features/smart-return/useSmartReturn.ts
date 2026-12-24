import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SmartReturnSettings, UpdateSmartReturnSettingsRequest } from '@parkio/types';
import { localDayKey, smartReturnSettingsOnDay } from '@parkio/validation';
import { meKeys } from '@/data/keys';
import { mySmartReturnQueryOptions } from '@/data/query-options/me';
import { useSessionMutation } from '@/data/useSessionMutation';
import { usersApi } from '@/services/api';

/**
 * Smart Return settings/today state — disabled entirely when feature-flagged off.
 * Today's state is the device-local day's: an answer or plan of an earlier day reads as not
 * answered, also from a cached response and on a screen left open past midnight (#717).
 */
export function useSmartReturn() {
  const today = useTodayKey();
  const select = useCallback(
    (settings: SmartReturnSettings) => smartReturnSettingsOnDay(settings, today),
    [today],
  );
  return useQuery({ ...mySmartReturnQueryOptions(), select });
}

/** {@link todayKey}, read again at each local midnight. */
function useTodayKey(): string {
  const [wakeUps, setWakeUps] = useState(0);
  const today = todayKey();
  useEffect(() => {
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = setTimeout(() => setWakeUps((n) => n + 1), nextMidnight.getTime() - now.getTime());
    return () => clearTimeout(timer);
  }, [today, wakeUps]);
  return today;
}

export function useSmartReturnMutations() {
  const queryClient = useQueryClient();
  const sync = (settings: SmartReturnSettings) => {
    queryClient.setQueryData(meKeys.smartReturn(), settings);
  };

  const updateSettings = useSessionMutation({
    mutationFn: (body: UpdateSmartReturnSettingsRequest) => usersApi.updateSmartReturnSettings(body),
    onSuccess: sync,
  });
  const leftByCar = useSessionMutation({
    mutationFn: (expectedReturnAt: string) => usersApi.smartReturnLeftByCar({ expectedReturnAt }),
    onSuccess: sync,
  });
  const notByCar = useSessionMutation({
    mutationFn: () => usersApi.smartReturnNotByCar(),
    onSuccess: sync,
  });
  const updateTime = useSessionMutation({
    mutationFn: (expectedReturnAt: string) => usersApi.updateSmartReturnTime({ expectedReturnAt }),
    onSuccess: sync,
  });
  const cancelToday = useSessionMutation({
    mutationFn: () => usersApi.cancelSmartReturnToday(),
    onSuccess: sync,
  });

  return { updateSettings, leftByCar, notByCar, updateTime, cancelToday };
}

/** Today's date key (device-local) for one-shot morning-prompt gating. */
export function todayKey(now = new Date()): string {
  return localDayKey(now);
}

/** ISO timestamp for today at HH:mm (device timezone — Europe/Istanbul beta). */
export function todayAt(hours: number, minutes: number): string {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}
