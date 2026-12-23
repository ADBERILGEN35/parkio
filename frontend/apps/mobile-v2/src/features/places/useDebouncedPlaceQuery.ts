import { useEffect, useRef, useState } from 'react';
import type { LatLng } from '@parkio/geo';

/**
 * The words of a place search once typing pauses, with the map centre of that moment. A map that
 * moves later neither sends the same words again nor takes the results away.
 */
export function useDebouncedPlaceQuery(query: string, near: LatLng | null | undefined, delayMs: number) {
  const [search, setSearch] = useState({ text: query.trim(), near });
  const nearRef = useRef(near);
  useEffect(() => {
    nearRef.current = near;
  }, [near]);
  useEffect(() => {
    const id = setTimeout(() => {
      const text = query.trim();
      setSearch((previous) => (previous.text === text ? previous : { text, near: nearRef.current }));
    }, delayMs);
    return () => clearTimeout(id);
  }, [query, delayMs]);
  return search;
}
