import { useInfiniteQuery, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef, type RefObject } from 'react';

/** Rows per page in the staff's case and appeal lists. */
export const STAFF_LIST_PAGE_SIZE = 50;

/**
 * A staff list read page by page. The server sends no total: a full page means there may be another.
 * Rows that move between two reads (a new case shifts every page by one) are listed once. `loadOlder`
 * reads the next page and puts the keyboard on its first new row, since the button may be gone by then;
 * on the last row when the page brought nothing new and was the last one.
 */
export function useStaffPages<T extends { id: string }>(
  queryKey: QueryKey,
  readPage: (paging: { page: number; size: number }, signal: AbortSignal) => Promise<T[]>,
) {
  const listRef = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | null>(null);
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => readPage({ page: pageParam, size: STAFF_LIST_PAGE_SIZE }, signal),
    getNextPageParam: (lastPage, pages) =>
      lastPage.length >= STAFF_LIST_PAGE_SIZE ? pages.length : undefined,
  });

  const rows = query.data && [
    ...new Map(query.data.pages.flat().map((row) => [row.id, row] as const)).values(),
  ];
  const count = rows?.length ?? 0;
  const { hasNextPage, isFetchingNextPage } = query;
  useEffect(() => {
    const index = focusIndex.current;
    if (index === null || isFetchingNextPage) return;
    // Used up here in every case: a later refresh of the list must not pull the focus.
    focusIndex.current = null;
    if (index >= count && hasNextPage) return;
    const row = listRef.current?.querySelectorAll<HTMLLIElement>(':scope > li')[Math.min(index, count - 1)];
    row?.querySelector<HTMLElement>('button, a')?.focus();
  }, [count, hasNextPage, isFetchingNextPage]);

  const loadOlder = () => {
    if (isFetchingNextPage) return undefined;
    focusIndex.current = count;
    return query.fetchNextPage();
  };

  return { query, rows, listRef: listRef as RefObject<HTMLUListElement | null>, loadOlder };
}
