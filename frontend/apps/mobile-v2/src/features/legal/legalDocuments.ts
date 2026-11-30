import { useCallback } from 'react';
import * as Linking from 'expo-linking';
import { useT } from '@/i18n/LocaleProvider';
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

/** Opens the document in the browser. Resolves false when nothing could open it. */
export async function openLegalDocument(document: LegalDocument): Promise<boolean> {
  try {
    await Linking.openURL(LEGAL_DOCUMENT_URLS[document]);
    return true;
  } catch {
    return false;
  }
}

/** Opens a legal document, and says so in a toast when it could not be opened. */
export function useOpenLegalDocument(): (document: LegalDocument) => Promise<void> {
  const t = useT();
  const toast = useToast();
  return useCallback(
    async (document: LegalDocument) => {
      if (!(await openLegalDocument(document))) {
        toast.show(t('legal.openFailed'), 'error');
      }
    },
    [t, toast],
  );
}
