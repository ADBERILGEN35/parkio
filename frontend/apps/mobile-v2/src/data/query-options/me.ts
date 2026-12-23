import { queryOptions } from '@tanstack/react-query';
import { appConfig } from '@/config/env';
import { accountApi, usersApi } from '@/services/api';
import { meKeys } from '../keys';

export function myProfileQueryOptions() {
  return queryOptions({
    queryKey: meKeys.profile(),
    queryFn: ({ signal }) => usersApi.getMyProfile({ signal }),
  });
}

export function myStatsQueryOptions() {
  return queryOptions({
    queryKey: meKeys.stats(),
    queryFn: ({ signal }) => usersApi.getMyStats({ signal }),
  });
}

/**
 * Whether the server offers account deletion: it answers only while the feature is on. A refusal or
 * a failure is not repeated; the next visit of the profile asks again.
 */
export function accountDeletionStatusQueryOptions() {
  return queryOptions({
    queryKey: meKeys.accountDeletion(),
    queryFn: ({ signal }) => accountApi.deletionStatus(signal),
    retry: false,
    staleTime: 5 * 60_000,
  });
}

export function myVehicleQueryOptions() {
  return queryOptions({
    queryKey: meKeys.vehicle(),
    queryFn: ({ signal }) => usersApi.getMyVehicle({ signal }),
  });
}

export function myPreferencesQueryOptions() {
  return queryOptions({
    queryKey: meKeys.preferences(),
    queryFn: ({ signal }) => usersApi.getMyPreferences({ signal }),
  });
}

export function mySmartReturnQueryOptions() {
  return queryOptions({
    queryKey: meKeys.smartReturn(),
    queryFn: ({ signal }) => usersApi.getSmartReturn({ signal }),
    enabled: appConfig.features.smartReturn,
    staleTime: 60_000,
  });
}
