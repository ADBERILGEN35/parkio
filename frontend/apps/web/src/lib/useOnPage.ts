import { useEffect, useRef } from 'react';

/**
 * Whether the component that calls this is still on the page when an answer arrives. A form tells its failure itself,
 * so a toast with the same news is only for a user who has left the form by then.
 */
export function useOnPage() {
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);
  return onPage;
}
