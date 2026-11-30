import { Redirect } from 'expo-router';
import { appConfig } from '@/config/env';
import { SavedPlacesScreen } from '@/features/places/SavedPlacesScreen';

/** Saved places, favourites and recents (#684) — part of the Smart Parking Assistant. */
export default function SavedPlacesRoute() {
  if (!appConfig.features.smartParkingAssistant) {
    return <Redirect href="/(main)/(tabs)/profile" />;
  }
  return <SavedPlacesScreen />;
}
