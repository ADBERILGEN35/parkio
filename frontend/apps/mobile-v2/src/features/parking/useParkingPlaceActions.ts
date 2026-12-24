import { useCallback, useRef } from 'react';
import { Platform, Share } from 'react-native';
import * as Linking from 'expo-linking';
import type { ParkingSessionResponse } from '@parkio/types';
import { useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { useToast } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import {
  buildParkingMapsHttpsUrl,
  buildParkingPlaceUrl,
  buildParkingShareContent,
} from './parkingLocationLinks';

type PlaceAction = (place: Pick<ParkingSessionResponse, 'latitude' | 'longitude'>) => Promise<void>;

/**
 * Opens the place of a past parking in the maps app, or shares it, as the web's history does. The
 * position goes to that app only: no log, no event, nothing kept.
 */
export function useParkingPlaceActions(): { openPlace: PlaceAction; sharePlace: PlaceAction } {
  const t = useT();
  const toast = useToast();
  // Two presses, on one row or on two, would open two sheets.
  const inFlight = useRef(false);

  const run = useCallback(
    async (action: () => Promise<unknown>, failed: TranslationKey) => {
      if (inFlight.current) return;
      inFlight.current = true;
      const { sessionEpoch } = useAuthStore.getState();
      try {
        await action();
      } catch {
        // A share sheet can outlast the session, and the next account did not press anything.
        if (useAuthStore.getState().sessionEpoch === sessionEpoch) toast.show(t(failed), 'error');
      } finally {
        inFlight.current = false;
      }
    },
    [t, toast],
  );

  const openPlace = useCallback<PlaceAction>(
    ({ latitude, longitude }) =>
      run(async () => {
        const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'default';
        const label = t('parkingSession.navigate.mapLabel');
        try {
          await Linking.openURL(buildParkingPlaceUrl(latitude, longitude, platform, label));
        } catch {
          // No maps app: the browser can show the place.
          await Linking.openURL(buildParkingMapsHttpsUrl(latitude, longitude));
        }
      }, 'parkingSession.navigate.failed'),
    [run, t],
  );

  const sharePlace = useCallback<PlaceAction>(
    ({ latitude, longitude }) =>
      run(async () => {
        const { message, url } = buildParkingShareContent(
          latitude,
          longitude,
          t('parkingSession.share.messageLead'),
        );
        await Share.share(Platform.OS === 'ios' ? { message, url } : { message });
      }, 'parkingSession.share.failed'),
    [run, t],
  );

  return { openPlace, sharePlace };
}
