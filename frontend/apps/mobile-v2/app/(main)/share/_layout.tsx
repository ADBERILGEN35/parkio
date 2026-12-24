import { Stack } from 'expo-router';
import { pageColumn } from '@/components/layout/pageColumn';
import { useTheme } from '@/theme/ThemeProvider';

const pageLayout = pageColumn(['camera']);

export default function ShareLayout() {
  const theme = useTheme();
  return (
    <Stack
      screenLayout={pageLayout}
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.colors.background },
        gestureEnabled: false,
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen
        name="camera"
        options={{ animation: 'fade', contentStyle: { backgroundColor: '#0B1626' }, gestureEnabled: true }}
      />
    </Stack>
  );
}
