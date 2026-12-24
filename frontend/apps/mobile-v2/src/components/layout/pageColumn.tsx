import type { ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { PageInFront } from '@/components/ui/announce';

/** The widest a page gets (dp): forms and buttons as wide as a tablet are hard to read and to reach. */
export const PAGE_MAX_WIDTH = 640;

/**
 * The `screenLayout` of a navigator: each page keeps to a column in the middle of the screen, apart
 * from the routes in `fullWidth` (a map, the camera, a navigator with columns of its own). The app is
 * locked upright, but from 600 dp on Android 16 ignores that.
 */
export function pageColumn(fullWidth: readonly string[] = []) {
  return function PageColumn({ route, children }: { route: { name: string }; children: ReactElement }) {
    return (
      <PageFront>
        {fullWidth.includes(route.name) ? children : <View style={styles.column}>{children}</View>}
      </PageFront>
    );
  };
}

/** A page stays mounted under the one that was opened from it, and must not speak from there. */
function PageFront({ children }: { children: ReactElement }) {
  const focused = useIsFocused();
  return <PageInFront.Provider value={focused}>{children}</PageInFront.Provider>;
}

const styles = StyleSheet.create({
  column: { flex: 1, width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' },
});
