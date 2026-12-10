import { Button, Icon } from '@parkio/ui';
import { Component, Suspense, lazy, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MapPickerProps } from './MapPicker';
import type { SpotMapProps } from './SpotMap';

/**
 * The small maps of the spot page, the facility page and the share wizard, loaded when they are
 * shown. A static import made each of those pages wait for MapLibre (about 260 kB gzip) before
 * any of its text could render (E2E-WE-06); `MapPage` and `PublicExplorePage` already load their
 * map this way.
 *
 * Loaded later, the map can fail on its own: its file or its CSS is gone after a deploy, the
 * connection dropped, or MapLibre throws while it draws. That failure stays in the map's box
 * (D955-02): the page keeps its text and inputs, the box says the map could not load and offers
 * a retry, which asks for the file again.
 */
const loadSpotMap = () => import('./SpotMap').then((module) => ({ default: module.SpotMap }));
const loadMapPicker = () => import('./MapPicker').then((module) => ({ default: module.MapPicker }));

/** Holds the map's place while MapLibre loads, so nothing moves when it arrives. */
function MapPlaceholder({ height }: { height: number }) {
  return (
    <div
      aria-hidden="true"
      data-testid="map-placeholder"
      className="w-full animate-pulse bg-surface-container"
      style={{ height }}
    />
  );
}

type BoundaryProps = { children: ReactNode; fallback: ReactNode };

class MapErrorBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function MapUnavailable({ height, message, onRetry }: { height: number; message: string; onRetry: () => void }) {
  const { t } = useTranslation('common');
  return (
    <div
      role="status"
      data-testid="map-unavailable"
      className="flex w-full flex-col items-start justify-center gap-sm bg-surface-container p-md"
      style={{ minHeight: Math.min(height, 200) }}
    >
      <p className="m-0 flex items-start gap-xs text-body-sm text-on-surface-variant">
        <Icon name="map" className="text-[18px] leading-none" />
        {message}
      </p>
      <Button type="button" variant="secondary" onClick={onRetry}>
        <Icon name="refresh" className="text-[16px] leading-none" />
        {t('actions.retry')}
      </Button>
    </div>
  );
}

type LazyMap<P extends object> = {
  load: () => Promise<{ default: ComponentType<P> }>;
  Module: ComponentType<P>;
};

function lazyMap<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): LazyMap<P> {
  return { load, Module: lazy(load) };
}

const spotMap = lazyMap(loadSpotMap);
const mapPicker = lazyMap(loadMapPicker);

/**
 * The shared lazy component, so a map loaded once shows at once on the next page. React keeps a
 * failed load as failed: a retry replaces it with a new load for every later mount too.
 */
function useLazyMap<P extends object>(entry: LazyMap<P>) {
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const retry = () => {
    entry.Module = lazy(entry.load);
    setAttempt((count) => count + 1);
    // The pressed button goes away: focus stays on the map's box instead of falling to the page.
    box.current?.focus();
  };
  return { Module: entry.Module, attempt, retry, box };
}

export function LazySpotMap(props: SpotMapProps) {
  const { t } = useTranslation('common');
  const { Module, attempt, retry, box } = useLazyMap(spotMap);
  const height = props.height ?? 220;
  return (
    <div ref={box} tabIndex={-1}>
      <MapErrorBoundary
        key={attempt}
        fallback={<MapUnavailable height={height} message={t('lazyMap.failed')} onRetry={retry} />}
      >
        <Suspense fallback={<MapPlaceholder height={height} />}>
          <Module {...props} />
        </Suspense>
      </MapErrorBoundary>
    </div>
  );
}

export function LazyMapPicker(props: MapPickerProps) {
  const { t } = useTranslation('common');
  const { Module, attempt, retry, box } = useLazyMap(mapPicker);
  const height = props.height ?? 280;
  return (
    <div ref={box} tabIndex={-1}>
      <MapErrorBoundary
        key={attempt}
        fallback={<MapUnavailable height={height} message={t('lazyMap.pickerFailed')} onRetry={retry} />}
      >
        <Suspense fallback={<MapPlaceholder height={height} />}>
          <Module {...props} />
        </Suspense>
      </MapErrorBoundary>
    </div>
  );
}
