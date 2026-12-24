import { useState } from 'react';
import { discoveryFailureKind } from './discoveryQueryState';

/**
 * Whether the server has said that what the page shows is gone. A query keeps the record it had, and a
 * later request that fails in another way would bring it back to the screen: only an answer does.
 */
export function useGone(
  read: { data: unknown; isError: boolean; error: unknown },
  id: string,
): boolean {
  const [goneId, setGoneId] = useState<string | null>(null);
  const refused = read.isError && discoveryFailureKind(read.error) === 'not_found';
  const answered = !read.isError && read.data !== undefined;
  const gone = refused || (goneId === id && !answered);
  if (gone !== (goneId === id)) setGoneId(gone ? id : null);
  return gone;
}
