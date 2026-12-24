import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SUPPORT_CONTACT_EMAIL } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { ListRow } from '@/components/ui/ListRow';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { installedAppVersion } from '@/config/appVersion';
import { appConfig } from '@/config/env';
import {
  LEGAL_DOCUMENT_LABEL_KEYS,
  useOpenLegalDocument,
  type LegalDocument,
} from '@/features/legal/legalDocuments';
import { useWriteToSupport } from '@/features/support/useWriteToSupport';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

const LEGAL_ROWS = [
  { document: 'terms', icon: 'file-document-outline' },
  { document: 'privacy', icon: 'shield-lock-outline' },
] as const satisfies readonly {
  document: LegalDocument;
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
}[];

export default function AboutScreen() {
  const theme = useTheme();
  const t = useT();
  const openDocument = useOpenLegalDocument();
  const writeToSupport = useWriteToSupport();
  const insets = useSafeAreaInsets();
  const { colors } = theme;
  // The installed build, so a report can be matched to it; app.json's version is the same on every build.
  const installed = installedAppVersion();
  const version = installed.build ? `${installed.version ?? '—'} (${installed.build})` : (installed.version ?? '—');

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('profile.about.title')} />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.hero}>
          <Image source={require('../../../assets/images/icon.png')} style={styles.logo} />
          <AppText variant="headlineMd" accessibilityRole="text">
            Parkio
          </AppText>
          {appConfig.appEnv !== 'production' ? <Chip label={t('profile.about.stage')} size="sm" /> : null}
        </View>

        <Card style={styles.card}>
          <ListRow
            icon="tag-outline"
            label={t('profile.about.version')}
            trailing={
              <AppText variant="bodyMd" tabular color={colors.onSurfaceVariant}>
                {appConfig.appEnv !== 'production' ? `${version} · ${appConfig.appEnv}` : version}
              </AppText>
            }
            showChevron={false}
          />
        </Card>

        <Card style={styles.card}>
          <ListRow
            icon="email-outline"
            label={t('support.title')}
            // On the screen, so that it can also be used without a mail app.
            sublabel={SUPPORT_CONTACT_EMAIL}
            accessibilityRole="link"
            onPress={() => void writeToSupport()}
            trailing={<MaterialCommunityIcons name="open-in-new" size={18} color={colors.outline} />}
            showChevron={false}
          />
          {LEGAL_ROWS.map((row) => (
            <ListRow
              key={row.document}
              icon={row.icon}
              label={t(LEGAL_DOCUMENT_LABEL_KEYS[row.document])}
              accessibilityRole="link"
              onPress={() => void openDocument(row.document)}
              trailing={<MaterialCommunityIcons name="open-in-new" size={18} color={colors.outline} />}
              showChevron={false}
            />
          ))}
        </Card>

        <Card tone={1} shadow={false} style={styles.privacyCard}>
          <MaterialCommunityIcons name="shield-check-outline" size={20} color={colors.primaryInk} />
          <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.privacyText}>
            {t('profile.about.privacyNote')}
          </AppText>
        </Card>

        <AppText variant="labelSm" align="center" color={colors.outline}>
          {t('profile.about.footer', { year: new Date().getFullYear() })}
        </AppText>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 20, paddingTop: 8, gap: 14 },
  hero: { alignItems: 'center', gap: 8, paddingVertical: 12 },
  logo: { width: 72, height: 72, borderRadius: 18 },
  card: {},
  privacyCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  privacyText: { flex: 1 },
});
