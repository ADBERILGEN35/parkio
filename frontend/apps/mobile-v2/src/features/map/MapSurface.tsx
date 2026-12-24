import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { LatLng } from '@parkio/geo';
import { AppText } from '@/components/ui/AppText';
import { Spoken } from '@/components/ui/Spoken';
import { sentences } from '@/components/ui/announce';
import { useLocale } from '@/i18n/LocaleProvider';
import { trackProductEvent } from '@/services/productAnalytics';
import { serverTimeAt } from '@/services/serverClock';
import { useTheme } from '@/theme/ThemeProvider';
import { decodeMapBridgeMessage } from './mapBridgeDecode';
import {
  buildMapHtml,
  type MapMunicipalMarkerPayload,
  type MapSpotMarker,
} from './mapHtml';
import { mapUserAgentName } from './mapUserAgent';
import {
  shouldAllowMapWebViewNavigation,
  shouldAllowMapWebViewOpenWindow,
} from './mapWebViewNavigation';
import { buildParkioDispatchScript } from './safeJsonForHtmlScript';

export interface MapSurfaceHandle {
  setSpots: (spots: MapSpotMarker[]) => void;
  setSelected: (id: string | null) => void;
  setMunicipalFacilities: (facilities: MapMunicipalMarkerPayload[]) => void;
  setSelectedMunicipal: (id: string | null) => void;
  /** Destination pin for Smart Parking Assistant — distinct from parking markers. */
  setDestinationMarker: (
    marker: { lat: number; lng: number; label: string } | null,
  ) => void;
  /** Active ParkingSession pin — distinct from destination / municipal / community. */
  setParkedCarMarker: (
    marker: { lat: number; lng: number; label: string } | null,
  ) => void;
  /** Highlight recommended facility/spot ids already on the map (no duplicates). */
  setRecommendedHighlights: (
    payload: {
      communityIds: string[];
      municipalIds: string[];
      topCommunityId?: string | null;
      topMunicipalId?: string | null;
    } | null,
  ) => void;
  /** `padding`: the space cards take at the top and bottom; the target is centred in the rest. */
  flyTo: (target: CameraTarget) => void;
  jumpTo: (target: CameraTarget) => void;
  /** Fit camera to a geographic bounding box (public Explore framing). */
  fitBounds: (bounds: {
    west: number;
    south: number;
    east: number;
    north: number;
    maxZoom?: number;
    padding?: { top: number; bottom: number; left: number; right: number };
    silent?: boolean;
  }) => void;
  /** `approximate`: drawn as a wide area, not as an exact dot. */
  setUserLocation: (location: LatLng | null, options?: { approximate?: boolean }) => void;
  /** Reload the map document after a failure (the error overlay's retry; #683 list fallback). */
  retry: () => void;
}

export interface CameraTarget extends LatLng {
  zoom?: number;
  silent?: boolean;
  padding?: { top: number; bottom: number };
}

/**
 * A map document that has not booted by then is treated as failed (`timeout`), so its owner can
 * show the list fallback instead of an empty map.
 */
export const MAP_BOOT_TIMEOUT_MS = 10_000;

/** Renderer deaths restarted silently before the map shows its error state with the retry. */
const MAX_DOCUMENT_RESTARTS = 2;

/** Camera commands: a fresh document must not replay a move that was meant for the old view. */
const CAMERA_OPS = new Set(['flyTo', 'jumpTo', 'fitBounds']);

interface QueuedCommand {
  op: unknown;
  script: string;
}

/** Ids of the map documents built by this app run; messages name the document that sent them. */
let nextMapDocumentId = 1;

export interface MapMoveEvent extends LatLng {
  zoom: number;
  byGesture: boolean;
}

export interface MapSurfaceProps {
  initialCenter: LatLng;
  initialZoom: number;
  /** Interactive spot markers (main map); pickers pass false. */
  interactiveSpots?: boolean;
  /** False for a map that only shows a place: a drag would move it away from the pin drawn over it. */
  interactive?: boolean;
  /** The page's list stands in the map's place: a screen reader finds nothing of the map behind it. */
  covered?: boolean;
  /**
   * The map document can take markers and camera commands (it booted). `cameraCommandsFlushed`:
   * a camera move queued for this document ran at boot.
   */
  onReady?: (info: { cameraCommandsFlushed: boolean }) => void;
  /** MapLibre finished loading the first view (every tile in view loaded or failed). */
  onLoad?: () => void;
  /** Fired when the WebView map reports an init/runtime error. */
  onError?: (code: string) => void;
  onSpotTap?: (id: string) => void;
  onMunicipalTap?: (id: string) => void;
  onMapTap?: () => void;
  onMoveEnd?: (event: MapMoveEvent) => void;
  /** Continuous move stream (center pin tracking). */
  onMove?: (center: LatLng) => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * The WebView map renderer. Imperative bridge via ref; commands sent before
 * the map document boots are queued and flushed then. Markers and the camera
 * need no tiles, so readiness does not wait for MapLibre `load`. Rebuilds only
 * when the theme mode flips (marker/count state is re-pushed by the owner on
 * the next `onReady`).
 */
export const MapSurface = forwardRef<MapSurfaceHandle, MapSurfaceProps>(function MapSurface(
  {
    initialCenter,
    initialZoom,
    interactiveSpots = true,
    interactive = true,
    covered = false,
    onReady,
    onLoad,
    onError,
    onSpotTap,
    onMunicipalTap,
    onMapTap,
    onMoveEnd,
    onMove,
    style,
  },
  ref,
) {
  const theme = useTheme();
  const { locale, t } = useLocale();
  const webViewRef = useRef<WebView>(null);
  const readyRef = useRef(false);
  const loadedRef = useRef(false);
  // The current document has booted or reported an error.
  const reportedRef = useRef(false);
  const queueRef = useRef<QueuedCommand[]>([]);
  const retryPendingRef = useRef(false);
  const restartCountRef = useRef(0);
  const [webViewEpoch, setWebViewEpoch] = useState(0);
  const [mapErrorCode, setMapErrorCode] = useState<string | null>(null);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  // Test-only injection. __DEV__ hard-gate: never active in release/production bundles
  // even if EXPO_PUBLIC_FORCE_MAP_INIT_FAIL is somehow present at build time.
  // Not actual GPU capability loss — see mapHtml hasWebGl2 probe for that path.
  const forceInitFailure =
    __DEV__ && process.env.EXPO_PUBLIC_FORCE_MAP_INIT_FAIL === 'true';
  const emitMove = onMove !== undefined;

  const mapDocument = useMemo(() => {
    const dark = theme.mode === 'dark';
    const documentId = `map-${nextMapDocumentId++}`;
    const html = buildMapHtml({
      documentId,
      center: initialCenter,
      zoom: initialZoom,
      mode: theme.mode,
      interactiveSpots,
      interactive,
      forceInitFailure,
      emitMove,
      language: locale,
      labels: {
        map: t('map.page.title'),
        toggleAttribution: t('map.page.toggleAttribution'),
        userLocation: t('map.page.userLocation'),
        approximateUserLocation: t('map.page.approximateUserLocation'),
      },
      colors: {
        fresh: dark ? '#4D8DFF' : '#0050CB',
        aging: dark ? '#FFB955' : '#A06500',
        expiring: dark ? '#FFB4AB' : '#BA1A1A',
        track: dark ? '#1D3049' : '#DCE9FF',
        pillBg: dark ? '#16273F' : '#FFFFFF',
        pillText: dark ? '#E7ECF7' : '#0B1C30',
        muted: '#727687',
        primary: dark ? '#4D8DFF' : '#0050CB',
        userDot: dark ? '#4D8DFF' : '#0050CB',
        userHalo: dark ? 'rgba(77,141,255,0.25)' : 'rgba(0,80,203,0.18)',
        municipal: theme.colors.secondary,
        municipalGlyph: dark ? '#0B1626' : '#FFFFFF',
        communityGlyph: '#FFFFFF',
      },
    });
    return { documentId, html };
    // Another theme or language, or the forced-init test flag, warrants a rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme.mode, locale, forceInitFailure, emitMove, webViewEpoch]);

  // A new document starts without the bridge: queue commands until it boots, and give up on it
  // if it never does (blocked script, hung renderer).
  const html = mapDocument.html;
  const documentIdRef = useRef(mapDocument.documentId);
  useLayoutEffect(() => {
    documentIdRef.current = mapDocument.documentId;
    readyRef.current = false;
    loadedRef.current = false;
    reportedRef.current = false;
  }, [mapDocument]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (reportedRef.current) return;
      reportedRef.current = true;
      setMapErrorCode('timeout');
      if (retryPendingRef.current) {
        retryPendingRef.current = false;
        trackProductEvent('retry_outcome', { retryOutcome: 'failed' });
      }
      onErrorRef.current?.('timeout');
    }, MAP_BOOT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [html]);

  const dispatch = useCallback((payload: Record<string, unknown>) => {
    const script = buildParkioDispatchScript(payload);
    if (!readyRef.current) {
      queueRef.current.push({ op: payload.op, script });
      return;
    }
    webViewRef.current?.injectJavaScript(script);
  }, []);

  // The WebView's renderer died (Android) or its content process ended (iOS): the page is gone and
  // a reload would boot the same document again. Start a new one, so the boot, queue and
  // watchdog run as on first load; commands sent until it boots are queued for it. A renderer that
  // keeps dying ends in the error state, so the owner can offer its list fallback.
  const restartDocument = useCallback(() => {
    readyRef.current = false;
    if (restartCountRef.current >= MAX_DOCUMENT_RESTARTS) {
      reportedRef.current = true;
      setMapErrorCode('renderer-gone');
      if (retryPendingRef.current) {
        retryPendingRef.current = false;
        trackProductEvent('retry_outcome', { retryOutcome: 'failed' });
      }
      onErrorRef.current?.('renderer-gone');
      return;
    }
    restartCountRef.current += 1;
    queueRef.current = queueRef.current.filter((command) => !CAMERA_OPS.has(String(command.op)));
    setMapErrorCode(null);
    setWebViewEpoch((epoch) => epoch + 1);
  }, []);

  const retryMap = useCallback(() => {
    trackProductEvent('retry_attempted');
    retryPendingRef.current = true;
    restartCountRef.current = 0;
    readyRef.current = false;
    queueRef.current = [];
    setMapErrorCode(null);
    setWebViewEpoch((epoch) => epoch + 1);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      setSpots: (spots) => {
        // The page has only the phone's clock, and the times of the spots are the server's.
        const phoneNow = Date.now();
        dispatch({ op: 'setSpots', spots, clockOffsetMs: Math.round(serverTimeAt(phoneNow) - phoneNow) });
      },
      setSelected: (id) => dispatch({ op: 'setSelected', id }),
      setMunicipalFacilities: (facilities) =>
        dispatch({ op: 'setMunicipalFacilities', facilities }),
      setSelectedMunicipal: (id) => dispatch({ op: 'setSelectedMunicipal', id }),
      setDestinationMarker: (marker) => dispatch({ op: 'setDestinationMarker', marker }),
      setParkedCarMarker: (marker) => dispatch({ op: 'setParkedCarMarker', marker }),
      setRecommendedHighlights: (payload) =>
        dispatch({ op: 'setRecommendedHighlights', payload }),
      flyTo: ({ lat, lng, zoom, silent, padding }) =>
        dispatch({ op: 'flyTo', lat, lng, zoom, silent, padding }),
      jumpTo: ({ lat, lng, zoom, silent, padding }) =>
        dispatch({ op: 'jumpTo', lat, lng, zoom, silent, padding }),
      fitBounds: ({ west, south, east, north, maxZoom, padding, silent }) =>
        dispatch({
          op: 'fitBounds',
          west,
          south,
          east,
          north,
          maxZoom,
          padding,
          silent,
        }),
      setUserLocation: (location, options) =>
        dispatch({
          op: 'setUserLocation',
          location,
          approximate: Boolean(options?.approximate),
        }),
      retry: retryMap,
    }),
    [dispatch, retryMap],
  );

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const decoded = decodeMapBridgeMessage(event.nativeEvent.data);
        if (!decoded.ok) {
          return;
        }
        const message = decoded.message;
        switch (message.type) {
          case 'boot':
          case 'ready': {
            // A late message from a document that has been replaced (theme change, retry).
            if (message.doc !== documentIdRef.current) break;
            // `ready` (tiles loaded) follows `boot` in the same document; only the first counts.
            if (!readyRef.current) {
              readyRef.current = true;
              reportedRef.current = true;
              setMapErrorCode(null);
              const queued = queueRef.current;
              queueRef.current = [];
              const cameraCommandsFlushed = queued.some((command) =>
                CAMERA_OPS.has(String(command.op)),
              );
              for (const { script } of queued) {
                webViewRef.current?.injectJavaScript(script);
              }
              if (retryPendingRef.current) {
                retryPendingRef.current = false;
                trackProductEvent('retry_outcome', { retryOutcome: 'succeeded' });
              }
              onReady?.({ cameraCommandsFlushed });
            }
            if (message.type === 'ready' && !loadedRef.current) {
              loadedRef.current = true;
              onLoad?.();
            }
            break;
          }
          case 'spotTap':
            onSpotTap?.(message.id);
            break;
          case 'municipalTap':
            onMunicipalTap?.(message.id);
            break;
          case 'mapTap':
            onMapTap?.();
            break;
          case 'moveEnd':
            onMoveEnd?.({
              lat: message.lat,
              lng: message.lng,
              zoom: message.zoom,
              byGesture: message.byGesture,
            });
            break;
          case 'move':
            onMove?.({ lat: message.lat, lng: message.lng });
            break;
          case 'error':
            console.warn('[map] webview error:', message.code);
            readyRef.current = false;
            reportedRef.current = true;
            setMapErrorCode(message.code);
            if (retryPendingRef.current) {
              retryPendingRef.current = false;
              trackProductEvent('retry_outcome', { retryOutcome: 'failed' });
            }
            onError?.(message.code);
            break;
          case 'debug':
            if (__DEV__) {
              console.log('[map]', message.message);
            }
            break;
          default:
            break;
        }
      } catch {
        // Never let untrusted WebView input crash the native handler.
      }
    },
    [onError, onLoad, onMapTap, onMove, onMoveEnd, onMunicipalTap, onReady, onSpotTap],
  );

  const onShouldStartLoadWithRequest = useCallback(
    (request: { url: string; isTopFrame?: boolean }) =>
      shouldAllowMapWebViewNavigation(request),
    [],
  );

  const errorTitle =
    mapErrorCode === 'webgl-unavailable'
      ? t('map.initError.webglTitle')
      : t('map.initError.title');
  const errorBody =
    mapErrorCode === 'webgl-unavailable'
      ? t('map.initError.webglBody')
      : t('map.initError.body');

  return (
    <View
      style={[styles.container, style]}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
    >
      <WebView
        key={webViewEpoch}
        ref={webViewRef}
        source={{ html }}
        onMessage={handleMessage}
        onRenderProcessGone={restartDocument}
        onContentProcessDidTerminate={restartDocument}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        onOpenWindow={() => {
          // Block window.open / target=_blank from becoming an external browser.
          void shouldAllowMapWebViewOpenWindow();
        }}
        // Inline HTML document only — no remote top-level origins.
        originWhitelist={['about:blank']}
        applicationNameForUserAgent={mapUserAgentName()}
        javaScriptEnabled
        // MapLibre DOM markers / localStorage not required; keep false for surface area.
        domStorageEnabled={false}
        allowsBackForwardNavigationGestures={false}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        overScrollMode="never"
        bounces={false}
        style={styles.webview}
        containerStyle={styles.webview}
        androidLayerType="hardware"
        {...(Platform.OS === 'android'
          ? {
              // Android: deny geolocation prompts from the map document.
              geolocationEnabled: false,
            }
          : {})}
      />
      {mapErrorCode && !covered ? (
        <View
          style={[styles.errorOverlay, { backgroundColor: theme.colors.background }]}
          testID="map-init-error"
        >
          <Spoken
            message={sentences(errorTitle, errorBody)}
            accessibilityRole="alert"
            style={styles.errorText}
          >
            <AppText variant="titleMd" style={styles.errorTitle}>
              {errorTitle}
            </AppText>
            <AppText variant="bodySm" color={theme.colors.onSurfaceVariant} style={styles.errorBody}>
              {errorBody}
            </AppText>
          </Spoken>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('map.initError.retry')}
            testID="map-init-retry"
            onPress={retryMap}
            style={[styles.retryButton, { backgroundColor: theme.colors.primary }]}
          >
            <AppText variant="labelMd" color={theme.colors.onPrimary}>
              {t('map.initError.retry')}
            </AppText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  errorOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 12,
  },
  errorText: { alignItems: 'center', gap: 12 },
  errorTitle: { textAlign: 'center' },
  errorBody: { textAlign: 'center', maxWidth: 320 },
  retryButton: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
});
