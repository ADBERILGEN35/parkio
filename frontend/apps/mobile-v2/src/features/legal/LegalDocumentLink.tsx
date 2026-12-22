import { Pressable, StyleSheet } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { fonts } from '@/theme/tokens';
import {
  LEGAL_DOCUMENT_LABEL_KEYS,
  useOpenLegalDocument,
  type LegalDocument,
} from './legalDocuments';

/** The app's minimum touch target (44pt, as `IconButton`). */
const MIN_TOUCH_TARGET = 44;

/** A text link that opens the terms of use or the privacy policy in the browser. */
export function LegalDocumentLink({ document }: { document: LegalDocument }) {
  const theme = useTheme();
  const t = useT();
  const openDocument = useOpenLegalDocument();
  const label = t(LEGAL_DOCUMENT_LABEL_KEYS[document]);

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint={t('legal.opensInBrowser')}
      onPress={() => void openDocument(document)}
      style={({ pressed }) => [styles.target, pressed && styles.pressed]}
    >
      <AppText variant="bodySm" color={theme.colors.primaryInk} style={styles.label}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  label: { fontFamily: fonts.semiBold },
});
