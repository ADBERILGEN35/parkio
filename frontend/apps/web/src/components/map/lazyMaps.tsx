import { Button, Icon } from '@parkio/ui';
import { Component, Suspense, lazy, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { failedFileState, isChunkLoadError } from '@/lib/chunkReload';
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
 * a retry, which asks for the file again. When the server says the file is gone, the box offers
 * the page reload instead, as an action the user chooses (the page may hold what was typed).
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

type BoundaryProps = { children: ReactNode; fallback: (error: unknown) => ReactNode };

class MapErrorBoundary extends Component<BoundaryProps, { failed: boolean; error?: unknown }> {
  state: { failed: boolean; error?: unknown } = { failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  render() {
    return this.state.failed ? this.props.fallback(this.state.error) : this.props.children;
  }
}

/**
 * Whether the map's file is gone from the server (a deploy since the page loaded), or may be:
 * WebKit's import error names no file to ask about.
 */
function useFileGone(error: unknown) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let current = true;
    if (navigator.onLine !== false && isChunkLoadError(error)) {
      void failedFileState(error).then((state) => current && setGone(state !== 'failed'));
    }
    return () => {
      current = false;
    };
  }, [error]);
  return gone;
}

type UnavailableProps = { height: number; message: string; goneMessage: string; error: unknown; onRetry: () => void };

function MapUnavailable({ height, message, goneMessage, error, onRetry }: UnavailableProps) {
  const { t } = useTranslation('common');
  const gone = useFileGone(error);
  return (
    <div
      role="status"
      data-testid="map-unavailable"
      className="flex w-full flex-col items-start justify-center gap-sm bg-surface-container p-md"
      style={{ minHeight: Math.min(height, 200) }}
    >
      <p className="m-0 flex items-start gap-xs text-body-sm text-on-surface-variant">
        <Icon name="map" className="text-[18px] leading-none" />
        {gone ? goneMessage : message}
      </p>
      {/* The reload is a second control after the retry: a press meant for the retry never lands on it. */}
      <div className="flex flex-wrap gap-sm">
        <Button type="button" variant="secondary" onClick={onRetry}>
          <Icon name="refresh" className="text-[16px] leading-none" />
          {t('actions.retry')}
        </Button>
        {gone ? (
          <Button type="button" variant="secondary" onClick={() => window.location.reload()}>
            {t('language.reload')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type LazyMap<P extends object> = {
  load: () => Promise<{ default: ComponentType<P> }>;
  Module: ComponentType<P>;
};

/**
 * Stylesheets of the maps whose request failed. Vite asks for a chunk's stylesheet once per page,
 * so a retry would draw the map without it (its pins far off their place): the retry asks here.
 */
const failedStylesheets = new Set<string>();

function requestStylesheet(href: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = new URL(href, document.baseURI).href;
    for (const old of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
      if (old.href === url) old.remove();
    }
    // Upper case (HTML lowers it): the lower-case word is an icon name the icon scan would ship.
    const link = document.createElement('LINK') as HTMLLinkElement;
    link.rel = 'stylesheet';
    link.crossOrigin = '';
    link.href = href;
    link.addEventListener('load', () => {
      failedStylesheets.delete(href);
      resolve();
    });
    link.addEventListener('error', () => reject(new Error(`Unable to preload CSS for ${href}`)));
    document.head.appendChild(link);
  });
}

function lazyMap<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): LazyMap<P> {
  // The map is not drawn while a stylesheet it needs is missing.
  const withStylesheets = async () => {
    await Promise.all([...failedStylesheets].map(requestStylesheet));
    try {
      return await load();
    } catch (error) {
      const stylesheet = /unable to preload css for (\S+)/i.exec(String(error))?.[1];
      if (stylesheet) failedStylesheets.add(stylesheet);
      throw error;
    }
  };
  return { load: withStylesheets, Module: lazy(withStylesheets) };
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
        fallback={(error) => (
          <MapUnavailable
            height={height}
            message={t('lazyMap.failed')}
            goneMessage={t('lazyMap.gone')}
            error={error}
            onRetry={retry}
          />
        )}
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
        fallback={(error) => (
          <MapUnavailable
            height={height}
            message={t('lazyMap.pickerFailed')}
            goneMessage={t('lazyMap.pickerGone')}
            error={error}
            onRetry={retry}
          />
        )}
      >
        <Suspense fallback={<MapPlaceholder height={height} />}>
          <Module {...props} />
        </Suspense>
      </MapErrorBoundary>
    </div>
  );
}
