import { useCallback } from 'react';
import { useT } from '@/i18n/LocaleProvider';
import { openLink } from '@/lib/openLink';
import { useToast } from '@/providers/ToastProvider';

/** The form of the waiting list, on the landing page. */
const WAITLIST_URL = 'https://parkio.dev/#waitlist';

/** Opens the waiting list in the browser, and says so in a toast when it could not be opened. */
export function useOpenWaitlist(): () => Promise<void> {
  const t = useT();
  const toast = useToast();
  return useCallback(async () => {
    if (!(await openLink(WAITLIST_URL))) toast.show(t('legal.openFailed'), 'error');
  }, [t, toast]);
}
