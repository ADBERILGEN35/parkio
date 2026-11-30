import { AppText } from '@/components/ui/AppText';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { fonts } from '@/theme/tokens';
import {
  LEGAL_DOCUMENT_LABEL_KEYS,
  useOpenLegalDocument,
  type LegalDocument,
} from './legalDocuments';

/** A text link that opens the terms of use or the privacy policy in the browser. */
export function LegalDocumentLink({ document }: { document: LegalDocument }) {
  const theme = useTheme();
  const t = useT();
  const openDocument = useOpenLegalDocument();

  return (
    <AppText
      variant="bodySm"
      color={theme.colors.primary}
      accessibilityRole="link"
      accessibilityHint={t('legal.opensInBrowser')}
      onPress={() => void openDocument(document)}
      suppressHighlighting
      style={{ fontFamily: fonts.semiBold }}
    >
      {t(LEGAL_DOCUMENT_LABEL_KEYS[document])}
    </AppText>
  );
}
