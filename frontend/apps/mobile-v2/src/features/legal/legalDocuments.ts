import { useCallback } from 'react';
import { useT } from '@/i18n/LocaleProvider';
import { openLink } from '@/lib/openLink';
import { useToast } from '@/providers/ToastProvider';

/**
 * The terms of use and the privacy policy, at the canonical URLs that web links at sign-up
 * (`RegisterPage`) and the marketing site serves.
 */
export const LEGAL_DOCUMENT_URLS = {
  terms: 'https://parkio.dev/terms/',
  privacy: 'https://parkio.dev/privacy/',
} as const;

export type LegalDocument = keyof typeof LEGAL_DOCUMENT_URLS;

export const LEGAL_DOCUMENT_LABEL_KEYS = {
  terms: 'legal.terms',
  privacy: 'legal.privacy',
} as const satisfies Record<LegalDocument, string>;

/** Opens a legal document, and says so in a toast when it could not be opened. */
export function useOpenLegalDocument(): (document: LegalDocument) => Promise<void> {
  const t = useT();
  const toast = useToast();
  return useCallback(
    async (document: LegalDocument) => {
      if (!(await openLink(LEGAL_DOCUMENT_URLS[document]))) {
        toast.show(t('legal.openFailed'), 'error');
      }
    },
    [t, toast],
  );
}
