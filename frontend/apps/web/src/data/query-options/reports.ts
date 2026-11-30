import { queryOptions } from '@tanstack/react-query';
import type { ParkioSdk } from '@/app/sdk';
import { reportsKeys } from '@/data/keys';

export function myReportsQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: reportsKeys.all,
    queryFn: ({ signal }) => sdk.moderationApi.getMyReports({ signal }),
  });
}

/** The decisions about the caller, each saying whether it can still be appealed (#667). */
export function casesAboutMeQueryOptions(sdk: ParkioSdk) {
  return queryOptions({
    queryKey: reportsKeys.casesAboutMe(),
    queryFn: ({ signal }) => sdk.moderationApi.getCasesAboutMe({ signal }),
  });
}
