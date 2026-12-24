import { Icon } from '@parkio/ui';
import { useMap } from 'react-map-gl/maplibre';
import { useTranslation } from 'react-i18next';

export interface MapFloatingControlsProps {
  onLocate: () => void;
  locating: boolean;
  /** Offset controls left when the results sidebar is open (`lg`, as MapPage shows it). */
  sidebarOpen?: boolean;
  /** Room in px a panel covers at the bottom of the map: the rail sits just above it. */
  bottomInset?: number;
  /** When set, shows a compact recenter-on-parked-car control. */
  onFocusParkedCar?: () => void;
  /**
   * The zoom buttons, on by default. Without a map (a browser that cannot start the map's worker,
   * D-F3a) the rail keeps only locate, which still moves the page's lists to the user.
   */
  zoom?: boolean;
}

const railButtonClass =
  'flex h-touch w-touch items-center justify-center text-on-surface transition-colors hover:bg-surface-container focus:outline-none focus-visible:ring-4 focus-visible:ring-primary focus-visible:ring-inset motion-safe:active:scale-95 aria-disabled:opacity-60';

/**
 * Locate + zoom stack — DESIGN_SYSTEM §2.5 map controls.
 * Must render inside a react-map-gl `<Map>`, unless `zoom` is false.
 *
 * One coherent right-side rail: locate / zoom-in / zoom-out share a single
 * pill so they never read as disconnected floating widgets. Explore must pass
 * {@link sidebarOpen}=false so the rail is not shifted for a MapPage sidebar.
 */
export function MapFloatingControls({
  onLocate,
  locating,
  sidebarOpen = true,
  bottomInset,
  onFocusParkedCar,
  zoom = true,
}: MapFloatingControlsProps) {
  const { t } = useTranslation('map');
  const { current: map } = useMap();

  return (
    <div
      data-testid="map-floating-controls"
      className={`pointer-events-none absolute z-[1055] flex flex-col items-end gap-[6px] bottom-[max(88px,calc(env(safe-area-inset-bottom)+68px))] right-md ${
        // At the map's right edge on desktop, the rail sits above MapLibre's bottom-right attribution.
        // Lower, its zoom-out button covered the attribution toggle (WCAG 2.5.8, Asana 1219147334320125).
        sidebarOpen ? 'lg:bottom-md lg:right-[26.25rem]' : 'md:bottom-12 md:right-md'
      }`}
      // Moved, not placed anew: a control that changes its place on the page is a layout shift.
      style={
        bottomInset === undefined ? undefined : { bottom: 8, transform: `translateY(-${bottomInset}px)` }
      }
    >
      {onFocusParkedCar ? (
        <button
          type="button"
          aria-label={t('parkingSession.recenterAria')}
          title={t('parkingSession.recenterAria')}
          data-testid="parked-car-recenter"
          onClick={onFocusParkedCar}
          className="pointer-events-auto flex h-touch w-touch items-center justify-center rounded-full bg-surface-container-lowest text-on-surface shadow-lg transition-all duration-std hover:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 motion-safe:active:scale-95"
        >
          <Icon name="directions_car" className="text-[min(1.25rem,28px)] leading-none text-primary" />
        </button>
      ) : null}
      <div
        data-testid="map-floating-rail"
        className="pointer-events-auto flex flex-col overflow-hidden rounded-full bg-surface-container-lowest shadow-lg"
      >
        <button
          type="button"
          aria-label={t('locateAria')}
          title={t('locateAria')}
          data-testid="map-floating-locate"
          // Not `disabled`: the pressed button would drop the keyboard to the page.
          aria-disabled={locating || undefined}
          aria-busy={locating || undefined}
          onClick={() => {
            if (!locating) onLocate();
          }}
          className={railButtonClass}
        >
          <Icon
            name={locating ? 'progress_activity' : 'my_location'}
            className="text-[min(1.25rem,28px)] leading-none text-primary"
          />
        </button>
        {zoom ? (
          <>
            <div className="h-px bg-outline-variant/20" aria-hidden="true" />
            <button
              type="button"
              aria-label={t('zoomIn')}
              title={t('zoomIn')}
              data-testid="map-floating-zoom-in"
              // A held Enter goes on zooming (app/heldEnter.ts).
              data-hold-enter
              // The press goes with the move, as MapLibre's own zoom buttons do: the page counts a move
              // that carries a browser event as the user's.
              onClick={(event) => map?.zoomIn(undefined, { originalEvent: event.nativeEvent })}
              className={railButtonClass}
            >
              <Icon name="add" className="text-[min(1.25rem,28px)] leading-none" />
            </button>
            <div className="h-px bg-outline-variant/20" aria-hidden="true" />
            <button
              type="button"
              aria-label={t('zoomOut')}
              title={t('zoomOut')}
              data-testid="map-floating-zoom-out"
              data-hold-enter
              onClick={(event) => map?.zoomOut(undefined, { originalEvent: event.nativeEvent })}
              className={railButtonClass}
            >
              <Icon name="remove" className="text-[min(1.25rem,28px)] leading-none" />
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
