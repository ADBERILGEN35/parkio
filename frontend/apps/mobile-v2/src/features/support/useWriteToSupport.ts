import { useCallback } from 'react';
import { SUPPORT_CONTACT_EMAIL } from '@parkio/types';
import { useT } from '@/i18n/LocaleProvider';
import { openLink } from '@/lib/openLink';
import { useToast } from '@/providers/ToastProvider';

/** Starts a mail to the support address. Without a mail app, a toast names the address to write to. */
export function useWriteToSupport(): (subject?: string) => Promise<void> {
  const t = useT();
  const toast = useToast();
  return useCallback(
    async (subject?: string) => {
      const query = subject ? `?subject=${encodeURIComponent(subject)}` : '';
      if (!(await openLink(`mailto:${SUPPORT_CONTACT_EMAIL}${query}`))) {
        toast.show(t('support.noMailApp', { email: SUPPORT_CONTACT_EMAIL }), 'error');
      }
    },
    [t, toast],
  );
}
