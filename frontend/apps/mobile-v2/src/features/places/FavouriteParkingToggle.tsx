import { View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { SpokenText } from '@/components/ui/Spoken';
import { appConfig } from '@/config/env';
import { placesKeys } from '@/data/keys';
import { useT } from '@/i18n/LocaleProvider';
import { placesApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';
import { savedPlaceFailure } from './savedPlaceFailure';
import { useSavedPlaceActions } from './useSavedPlaceActions';

/**
 * Adds a municipal facility to, or removes it from, the user's favourite parking (#684), which
 * the assistant's "Favori otoparklar" quick action lists. Shown with the assistant only.
 */
export function FavouriteParkingToggle({
  facilityId,
  enabled = appConfig.features.smartParkingAssistant,
}: {
  facilityId: string;
  enabled?: boolean;
}) {
  const t = useT();
  const { colors } = useTheme();
  const actions = useSavedPlaceActions();
  const status = useQuery({
    queryKey: placesKeys.favouriteParkingStatus(facilityId),
    queryFn: ({ signal }) => placesApi.favouriteParkingStatus([facilityId], signal),
    enabled,
    retry: false,
  });
  if (!enabled) return null;

  const favourited = status.data?.favouritedTargetIds.includes(facilityId) ?? false;
  const mutation = favourited ? actions.removeFavouriteParking : actions.addFavouriteParking;
  const error = actions.addFavouriteParking.error ?? actions.removeFavouriteParking.error;
  // The limit cannot be retried away (#684 review). A favourite already gone refreshes the status,
  // which then reads "Favorilere ekleyin", so it needs no message.
  const failure = error ? savedPlaceFailure(error) : null;
  return (
    <View>
      <Button
        label={t(favourited ? 'favouriteParking.remove' : 'favouriteParking.add')}
        icon={favourited ? 'star' : 'star-outline'}
        size="sm"
        variant="tonal"
        disabled={!status.isSuccess || mutation.isPending}
        testID="favourite-parking-toggle"
        onPress={() => mutation.mutate(facilityId)}
      />
      {failure === 'favouriteLimit' || failure === 'failed' ? (
        <SpokenText variant="bodySm" color={colors.error} accessibilityRole="alert">
          {t(failure === 'favouriteLimit' ? 'favouriteParking.limit' : 'favouriteParking.failed')}
        </SpokenText>
      ) : null}
    </View>
  );
}
