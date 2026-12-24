import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/ThemeProvider';

/** Over the list and the cards that scroll away with it, so that neither runs behind the clock. */
export function MapListTopEdge() {
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  return (
    <View
      pointerEvents="none"
      style={[styles.edge, { height: top, backgroundColor: colors.background }]}
    />
  );
}

const styles = StyleSheet.create({
  // Above the public map's cards, which lie over that map's own layers.
  edge: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3 },
});
