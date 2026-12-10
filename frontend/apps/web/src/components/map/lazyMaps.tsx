import { Button, Icon } from '@parkio/ui';
import { Component, Suspense, lazy, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { failedFileState, failedFileUrl, isChunkLoadError } from '@/lib/chunkReload';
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
  // Set in the constructor: a class field would bring the build's field helper into this chunk.
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  render() {
    return this.state.failed ? this.props.fallback(this.state.error) : this.props.children;
  }
}

type UnavailableProps = { height: number; message: string; reloadNote?: string; error: unknown; onRetry: () => void };

function MapUnavailable({ height, message, reloadNote, error, onRetry }: UnavailableProps) {
  const { t } = useTranslation('common');
  // Whether the map's file is gone from the server (a deploy since the page loaded), or may be:
  // WebKit's import error names no file to ask about.
  const [gone, setGone] = useState(false);
  // The box is mounted again for every attempt, so its error never changes.
  useEffect(() => {
    if (navigator.onLine !== false && isChunkLoadError(error)) {
      void failedFileState(error).then((state) => setGone(state !== 'failed'));
    }
  }, [error]);
  return (
    <div
      role="status"
      data-testid="map-unavailable"
      className="flex w-full flex-col items-start justify-center gap-sm bg-surface-container p-md"
      style={{ minHeight: Math.min(height, 200) }}
    >
      <p className="m-0 flex items-start gap-xs text-body-sm text-on-surface-variant">
        <Icon name="map" className="text-[18px] leading-none" />
        {gone && reloadNote ? `${message} ${reloadNote}` : message}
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
 * so a retry would draw the map without it (its pins far off their place): the retry asks here,
 * with a copy of the failed link that Vite left in the page.
 */
const failedStylesheets = new Set<string>();

function requestStylesheet(href: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = document.querySelector(`link[href="${href}"]`);
    if (!failed) return resolve();
    const link = failed.cloneNode() as HTMLLinkElement;
    link.onload = () => {
      failedStylesheets.delete(href);
      resolve();
    };
    link.onerror = () => reject(new Error(`Unable to preload CSS for ${href}`));
    failed.replaceWith(link);
  });
}

function lazyMap<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): LazyMap<P> {
  // The map is not drawn while a stylesheet it needs is missing.
  const withStylesheets = async () => {
    await Promise.all([...failedStylesheets].map(requestStylesheet));
    try {
      return await load();
    } catch (error) {
      const file = failedFileUrl(error);
      if (file?.endsWith('.css')) failedStylesheets.add(file);
      throw error;
    }
  };
  return { load: withStylesheets, Module: lazy(withStylesheets) };
}

const spotMap = lazyMap(loadSpotMap);
const mapPicker = lazyMap(loadMapPicker);

type LazyMapBoxProps<P extends object> = {
  entry: LazyMap<P>;
  props: P;
  height: number;
  message: string;
  /** What a reload would cost, said once the reload is offered. */
  reloadNote?: string;
};

/**
 * The shared lazy component, so a map loaded once shows at once on the next page. React keeps a
 * failed load as failed: a retry replaces it with a new load for every later mount too.
 */
function LazyMapBox<P extends object>({ entry, props, height, message, reloadNote }: LazyMapBoxProps<P>) {
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const retry = () => {
    entry.Module = lazy(entry.load);
    setAttempt((count) => count + 1);
    // The pressed button goes away: focus stays on the map's box instead of falling to the page.
    box.current?.focus();
  };
  const { Module } = entry;
  return (
    <div ref={box} tabIndex={-1}>
      <MapErrorBoundary
        key={attempt}
        fallback={(error) => (
          <MapUnavailable height={height} message={message} reloadNote={reloadNote} error={error} onRetry={retry} />
        )}
      >
        <Suspense fallback={<MapPlaceholder height={height} />}>
          <Module {...props} />
        </Suspense>
      </MapErrorBoundary>
    </div>
  );
}

export function LazySpotMap(props: SpotMapProps) {
  const { t } = useTranslation('common');
  return (
    <LazyMapBox
      entry={spotMap}
      props={props}
      height={props.height ?? 220}
      message={t('lazyMap.failed')}
    />
  );
}

export function LazyMapPicker(props: MapPickerProps) {
  const { t } = useTranslation('common');
  return (
    <LazyMapBox
      entry={mapPicker}
      props={props}
      height={props.height ?? 280}
      message={t('lazyMap.pickerFailed')}
      reloadNote={t('lazyMap.pickerReloadNote')}
    />
  );
}
