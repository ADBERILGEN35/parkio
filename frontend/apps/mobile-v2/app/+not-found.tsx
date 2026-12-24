import { Link } from 'expo-router';
import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

export default function NotFound() {
  const theme = useTheme();
  const t = useT();
  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <AppText variant="headlineMd" align="center" accessibilityRole="header">
        {t('notFound.title')}
      </AppText>
      <AppText variant="bodyMd" align="center" color={theme.colors.onSurfaceVariant}>
        {t('notFound.body')}
      </AppText>
      <Link href="/" style={styles.link}>
        <AppText variant="titleMd" color={theme.colors.primaryInk}>
          {t('tabs.map')}
        </AppText>
      </Link>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 24 },
  link: { marginTop: 16, padding: 8 },
});
