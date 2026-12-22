import { hashKey, useInfiniteQuery, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef, type RefObject } from 'react';

/** Rows per page in the staff's case and appeal lists. */
export const STAFF_LIST_PAGE_SIZE = 50;

/**
 * A staff list read page by page. The server sends no total: a full page means there may be another.
 * Rows that move between two reads (a new case shifts every page by one) are listed once. `loadOlder`
 * reads the next page and puts the keyboard on its first new row, since the button may be gone by then;
 * on the last row when the page brought nothing new and was the last one. Not when another list was chosen
 * or another control was used meanwhile, such as a note field: the keyboard then stays there.
 */
export function useStaffPages<T extends { id: string }>(
  queryKey: QueryKey,
  readPage: (paging: { page: number; size: number }, signal: AbortSignal) => Promise<T[]>,
) {
  const listRef = useRef<HTMLUListElement>(null);
  const list = hashKey(queryKey);
  const focusTarget = useRef<{ list: string; index: number; pressed: Element | null } | null>(null);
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
    const target = focusTarget.current;
    if (!target || (isFetchingNextPage && target.list === list)) return;
    // Used up here in every case: a later refresh of the list must not pull the focus.
    focusTarget.current = null;
    if (target.list !== list || (target.index >= count && hasNextPage)) return;
    // Still on the pressed button, or, when that is gone, on nothing the keyboard can reach by itself.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== target.pressed && focused.tabIndex >= 0) return;
    const rowElements = listRef.current?.querySelectorAll<HTMLLIElement>(':scope > li');
    rowElements?.[Math.min(target.index, count - 1)]?.querySelector<HTMLElement>('button, a')?.focus();
  }, [list, count, hasNextPage, isFetchingNextPage]);

  const loadOlder = () => {
    if (isFetchingNextPage) return undefined;
    focusTarget.current = { list, index: count, pressed: document.activeElement };
    return query.fetchNextPage();
  };

  return { query, rows, listRef: listRef as RefObject<HTMLUListElement | null>, loadOlder };
}
