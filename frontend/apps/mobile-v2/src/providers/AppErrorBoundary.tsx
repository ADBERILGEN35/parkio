import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, type ErrorBoundaryProps } from 'expo-router';
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
} from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { LocaleProvider, useT } from '@/i18n/LocaleProvider';
import { recordAppError } from '@/services/appErrors';
import { ThemeProvider, useTheme } from '@/theme/ThemeProvider';

/**
 * What a screen that failed to render shows instead of closing the app: try the same screen
 * again, or go back to the start, which sends a signed-in user to the map.
 */
export function AppErrorScreen({ error, retry }: ErrorBoundaryProps) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;

  useEffect(() => {
    void recordAppError(error, 'render');
  }, [error]);

  const goToStart = () => {
    try {
      router.replace('/');
    } catch {
      // No navigator to move: retrying still renders the app again.
    }
    void retry();
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.center}>
        <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer1 }]}>
          <MaterialCommunityIcons name="alert-circle-outline" size={34} color={colors.primaryInk} />
        </View>
        <AppText variant="headlineMd" align="center" accessibilityRole="header">
          {t('common.crash.title')}
        </AppText>
        <AppText variant="bodyMd" align="center" color={colors.onSurfaceVariant}>
          {t('common.crash.body')}
        </AppText>
      </View>
      <View style={styles.actions}>
        <Button label={t('common.retry')} onPress={() => void retry()} />
        <Button label={t('common.crash.home')} variant="ghost" onPress={goToStart} />
      </View>
    </SafeAreaView>
  );
}

/**
 * The root layout's boundary replaces the root layout, and with it the app's providers: this one
 * brings its own theme and locale, and nothing that could fail the same way.
 */
export function RootErrorBoundary(props: ErrorBoundaryProps) {
  return (
    // With the metrics known at launch it renders at once, not after a measuring pass.
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider>
        <LocaleProvider>
          <AppErrorScreen {...props} />
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, padding: 24, justifyContent: 'space-between' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  actions: { gap: 4, width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' },
  iconBubble: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
});
