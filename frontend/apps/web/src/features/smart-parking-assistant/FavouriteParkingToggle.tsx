import { Button, Icon } from '@parkio/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { frontendConfig } from '@/config/env';
import { useSavedPlaceActions } from '@/data/hooks/useSavedPlaceActions';
import { placesKeys } from '@/data/keys';

/**
 * Adds a municipal facility to, or removes it from, the user's favourite parking (#684), which
 * the assistant's "Favori otoparklar" quick action lists. Shown with the assistant only.
 */
export function FavouriteParkingToggle({
  facilityId,
  enabled = frontendConfig.features.smartParkingAssistant,
}: {
  facilityId: string;
  enabled?: boolean;
}) {
  const { t } = useTranslation('map');
  const { placesApi } = useParkioSdk();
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
    <div className="flex flex-col items-start gap-xs">
      <Button
        type="button"
        variant="outline"
        aria-pressed={favourited}
        disabled={!status.isSuccess || mutation.isPending}
        data-testid="favourite-parking-toggle"
        onClick={() => mutation.mutate(facilityId)}
      >
        <Icon name="star" className="text-[18px] leading-none text-primary" />
        {t(favourited ? 'favouriteParking.remove' : 'favouriteParking.add')}
      </Button>
      {failed ? (
        <p role="alert" className="m-0 text-label-sm text-error">
          {t('favouriteParking.failed')}
        </p>
      ) : null}
    </div>
  );
}
