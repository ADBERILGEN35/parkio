import { useCallback } from 'react';
import { Tabs, usePathname, useRouter } from 'expo-router';
import { pageColumn } from '@/components/layout/pageColumn';
import { AppTabBar } from '@/components/navigation/AppTabBar';
import { ParkedCarBar, SHOW_PARKED_CAR_PARAM } from '@/features/parking/ParkedCarBar';
import { ShareSourceSheet, type ShareSource } from '@/features/share/ShareSourceSheet';
import { usePlaceJustLeftStore } from '@/features/share/placeJustLeftStore';
import { useShareSheetStore } from '@/features/share/shareSheetStore';
import {
  useShareSessionStore,
  type ShareReturnHref,
} from '@/features/share/shareSessionStore';
import { draftPhotoExists } from '@/features/share/prepareImage';
import { isDraftPhotoTooOld, useShareDraftStore } from '@/features/share/state/shareDraftStore';
import { useT } from '@/i18n/LocaleProvider';
import { debugLog } from '@/lib/debugLog';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

const pageLayout = pageColumn(['map']);

function returnHrefFromPath(pathname: string): ShareReturnHref | undefined {
  if (pathname.includes('leaderboard')) return '/(main)/(tabs)/leaderboard';
  if (pathname.includes('my-spots')) return '/(main)/(tabs)/my-spots';
  if (pathname.includes('profile')) return '/(main)/(tabs)/profile';
  if (pathname.includes('map')) return '/(main)/(tabs)/map';
  return undefined;
}

/**
 * A share that starts from the card of the place just left has its pin there. A draft with a photo is about the place
 * in that photo and keeps its own.
 */
function pinPlaceJustLeft(): void {
  const { place, forget } = usePlaceJustLeftStore.getState();
  const draft = useShareDraftStore.getState();
  if (useShareSheetStore.getState().entry !== 'just-left' || !place || draft.photo) return;
  draft.setLocation(place.at, { source: 'just-left', leftAt: place.leftAt });
  forget();
}

export default function TabsLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const t = useT();
  const theme = useTheme();
  const shareSheetVisible = useShareSheetStore((s) => s.visible);
  const openSheet = useShareSheetStore((s) => s.open);
  const closeSheet = useShareSheetStore((s) => s.close);
  const beginSession = useShareSessionStore((s) => s.begin);

  const openShare = useCallback(
    (source: ShareSource) => {
      debugLog(`[ShareSheet] onPick source=${source} -> navigate share wizard`);
      const entry = useShareSheetStore.getState().entry;
      pinPlaceJustLeft();
      beginSession(entry, returnHrefFromPath(pathname));
      closeSheet();
      useShareDraftStore.getState().dismissResume();
      router.push({ pathname: '/(main)/share', params: { source } });
    },
    [beginSession, closeSheet, pathname, router],
  );

  const resumeShare = useCallback(() => {
    const draft = useShareDraftStore.getState();
    if (draft.photo && !draftPhotoExists(draft.photo.uri)) {
      draft.clearPhoto();
      draft.setStep('photo');
      toast.show(t('share.draft.photoMissing'), 'error');
    } else if (isDraftPhotoTooOld(draft.photo)) {
      // The sheet has said so above the button.
      draft.dropOldPhoto();
    }
    const entry = useShareSheetStore.getState().entry;
    pinPlaceJustLeft();
    beginSession(entry, returnHrefFromPath(pathname));
    closeSheet();
    draft.dismissResume();
    router.push('/(main)/share');
  }, [beginSession, closeSheet, pathname, router, t, toast]);

  return (
    <>
      <Tabs
        screenLayout={pageLayout}
        // Without a colour of its own the scene beside a page is React Navigation's light grey.
        screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: theme.colors.background } }}
        tabBar={(props) => (
          <>
            <ParkedCarBar
              hidden={props.state.routes[props.state.index]?.name === 'map'}
              onShowOnMap={() =>
                router.navigate({
                  pathname: '/(main)/(tabs)/map',
                  params: { [SHOW_PARKED_CAR_PARAM]: '1' },
                })
              }
            />
            <AppTabBar {...props} onSharePress={() => openSheet('tab-bar')} />
          </>
        )}
      >
        <Tabs.Screen name="map" />
        <Tabs.Screen name="my-spots" />
        <Tabs.Screen name="leaderboard" />
        <Tabs.Screen name="profile" />
      </Tabs>
      <ShareSourceSheet
        visible={shareSheetVisible}
        onClose={closeSheet}
        onPick={openShare}
        onResume={resumeShare}
      />
    </>
  );
}
