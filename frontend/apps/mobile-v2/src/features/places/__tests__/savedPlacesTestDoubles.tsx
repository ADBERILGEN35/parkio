/**
 * Test doubles shared by the saved places tests (#684): a fixed geocoded pick, and fixtures that
 * satisfy the places contracts.
 */
export const PICKED_DESTINATION = {
  label: 'Alsancak Gari',
  latitude: 38.4392,
  longitude: 27.1468,
  source: 'GEOCODING',
  placeIdentity: null,
  subtitle: 'Konak, Izmir',
} as const;

export const STAMP = '2026-11-30T10:00:00Z';
export const HOME_ID = '10000000-0000-4000-8000-000000000001';
export const FAVOURITE_ID = '20000000-0000-4000-8000-000000000002';
export const FACILITY_ID = '40000000-0000-4000-8000-000000000004';

/** Stand-in for DestinationSearchSheet: shows its title and picks PICKED_DESTINATION. */
export function PickerSheetDouble({
  open,
  title,
  onSelect,
}: {
  open: boolean;
  title?: string;
  onSelect: (item: { destination: typeof PICKED_DESTINATION }) => void;
}) {
  const { Pressable, Text, View } = require('react-native');
  if (!open) return null;
  return (
    <View testID="place-picker">
      <Text>{title}</Text>
      <Pressable accessibilityRole="button" onPress={() => onSelect({ destination: PICKED_DESTINATION })}>
        <Text>pick place</Text>
      </Pressable>
    </View>
  );
}
