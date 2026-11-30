import { View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { appConfig } from '@/config/env';
import { placesKeys } from '@/data/keys';
import { useT } from '@/i18n/LocaleProvider';
import { placesApi } from '@/services/api';
import { useTheme } from '@/theme/ThemeProvider';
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
  const failed = actions.addFavouriteParking.isError || actions.removeFavouriteParking.isError;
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
      {failed ? (
        <AppText variant="bodySm" color={colors.error} accessibilityRole="alert">
          {t('favouriteParking.failed')}
        </AppText>
      ) : null}
    </View>
  );
}
