import { queryOptions } from '@tanstack/react-query';
import { moderationApi } from '@/services/api';
import { reportsKeys } from '../keys';

export function myReportsQueryOptions() {
  return queryOptions({
    queryKey: reportsKeys.all,
    queryFn: ({ signal }) => moderationApi.getMyReports({ signal }),
  });
}

/** The decisions about the caller, each saying whether it can still be appealed (#667). */
export function casesAboutMeQueryOptions() {
  return queryOptions({
    queryKey: reportsKeys.casesAboutMe(),
    queryFn: ({ signal }) => moderationApi.getCasesAboutMe({ signal }),
  });
}
