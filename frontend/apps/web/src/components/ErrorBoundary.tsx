import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createCorrelationId } from '@parkio/api-client';
import { Button, LoadingState } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import i18n from 'i18next';
import type { AuthStore } from '@/auth/auth-store';
import { frontendConfig } from '@/config/env';
import { reportFrontendError } from '@/observability/errorReporting';

/** Holds the time of this tab's last automatic reload, across the reload itself. */
const CHUNK_RELOAD_KEY = 'parkio.chunk-reload-attempted';
/**
 * At most one automatic reload in this long. A chunk that is still missing after the reload fails
 * again within seconds, and then the fallback shows instead of another reload.
 */
const CHUNK_RELOAD_INTERVAL_MS = 5 * 60_000;
const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  // Firefox
  /error loading dynamically imported module/i,
  /loading chunk \d+ failed/i,
  /loading css chunk \d+ failed/i,
  /importing a module script failed/i,
  // Vite, for the stylesheet of a lazy chunk
  /unable to preload css/i,
];

interface ErrorBoundaryProps {
  children: ReactNode;
  authStore: AuthStore;
}

interface ErrorBoundaryState {
  error: Error | null;
  traceId: string | null;
  chunkReloading: boolean;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function isChunkLoadError(error: unknown): boolean {
  const normalized = toError(error);
  const text = `${normalized.name} ${normalized.message}`;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

function readAuthDestination(authStore: AuthStore): '/map' | '/login' {
  return authStore.getState().isAuthenticated ? '/map' : '/login';
}

/** Whether an automatic reload may happen now; if so, it is recorded as this tab's last one. */
function claimChunkReload(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    // A reload cannot fetch the missing file now: it would swap the app for the browser's offline
    // page. The fallback shows, and the reload is kept for when the connection is back.
    return false;
  }
  try {
    const lastReloadAt = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY));
    if (Math.abs(Date.now() - lastReloadAt) < CHUNK_RELOAD_INTERVAL_MS) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    // Storage is blocked, so the reload could not be remembered: every page load would repeat it.
    return false;
  }
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, traceId: null, chunkReloading: false };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return {
      error: toError(error),
      // Not crypto.randomUUID: a page served over plain HTTP has none, and a throw here unmounts the app.
      traceId: createCorrelationId(),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    const traceId = this.state.traceId ?? createCorrelationId();
    const chunkError = isChunkLoadError(error);

    reportFrontendError(error, {
      source: 'react.error-boundary',
      componentStack: info.componentStack ?? undefined,
      traceId,
      chunkError,
      userAuthState: this.props.authStore.getState().isAuthenticated
        ? 'authenticated'
        : 'anonymous',
    });

    if (chunkError && claimChunkReload()) {
      this.setState({ chunkReloading: true });
      window.location.reload();
    }
  }

  handleReload = (): void => {
    window.location.reload();
  };

  handleNavigate = (): void => {
    window.location.assign(readAuthDestination(this.props.authStore));
  };

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    if (this.state.chunkReloading) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-background px-md text-on-background">
          <LoadingState label={i18n.t('common:errorBoundary.reloading')} />
        </main>
      );
    }

    const destination = readAuthDestination(this.props.authStore);
    return (
      <main className="min-h-screen bg-background px-md py-xl text-on-background">
        <section className="mx-auto flex min-h-[70vh] max-w-xl flex-col justify-center">
          <p className="m-0 text-label-md font-semibold uppercase tracking-wider text-primary">
            Parkio
          </p>
          <h1 className="m-0 mt-sm text-headline-lg-mobile text-on-surface md:text-headline-lg">
            {i18n.t('common:errorBoundary.title')}
          </h1>
          <p className="m-0 mt-md text-body-lg text-on-surface-variant">
            {i18n.t('common:errorBoundary.description')}
          </p>
          <div className="mt-lg flex flex-wrap gap-sm">
            <Button onClick={this.handleReload}>{i18n.t('common:errorBoundary.reload')}</Button>
            <Button variant="outline" onClick={this.handleNavigate}>
              {destination === '/map'
                ? i18n.t('common:errorBoundary.goToMap')
                : i18n.t('common:errorBoundary.goToLogin')}
            </Button>
          </div>
          {this.state.traceId ? (
            <div className="mt-lg">
              <ErrorMessage
                message={i18n.t('common:errorBoundary.shareTrace')}
                traceId={this.state.traceId}
              />
            </div>
          ) : null}
          {!frontendConfig.isProductionLike ? (
            <pre className="mt-lg max-h-56 overflow-auto rounded-lg bg-surface-container p-md text-label-sm text-on-surface">
              {this.state.error.stack ?? this.state.error.message}
            </pre>
          ) : null}
        </section>
      </main>
    );
  }
}

export const __privateErrorBoundary = {
  CHUNK_RELOAD_KEY,
};
