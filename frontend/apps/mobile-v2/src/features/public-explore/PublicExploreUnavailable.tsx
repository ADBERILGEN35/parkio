import { StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/ui/EmptyState';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Anonymous Explore is not offered (#679): this build has it off, or the server does. Says so
 * and offers sign-in, instead of an error whose retry cannot succeed.
 */
export function PublicExploreUnavailable() {
  const t = useT();
  const theme = useTheme();
  const router = useRouter();
  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: theme.colors.background }]}
      testID="public-explore-unavailable"
    >
      <EmptyState
        title={t('publicExplore.unavailable.title')}
        body={t('publicExplore.unavailable.body')}
        ctaLabel={t('publicExplore.unavailable.signIn')}
        onCtaPress={() => router.push('/(auth)/login')}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, justifyContent: 'center' },
});
