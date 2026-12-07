import { RouterProvider } from 'react-router-dom';
import { AppRuntimeProvider } from '@/app/AppRuntimeProvider';
import type { WebAppRuntime } from '@/app/runtime';
import { AuthBootstrap } from '@/auth/AuthBootstrap';
import { AppToaster } from '@/components/AppToaster';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OfflineBanner } from '@/components/OfflineBanner';
import { LocaleBootstrap } from '@/i18n/LocaleBootstrap';
import { SessionQueryCacheSync } from '@/data/SessionQueryCacheSync';
import { QueryProvider } from '@/providers/QueryProvider';

function AppContent({ runtime }: { runtime: WebAppRuntime }) {
  return (
    <>
      <SessionQueryCacheSync />
      <AuthBootstrap />
      <LocaleBootstrap />
      <OfflineBanner />
      {/* Router updates without React transitions, as under React Router 6. With React Router 7's
          default, `startTransition`, a navigation between two lazy routes keeps the page left behind
          on screen while the next chunk loads, instead of showing that route's fallback. */}
      <RouterProvider router={runtime.router} useTransitions={false} />
      <AppToaster />
    </>
  );
}

export function App({ runtime }: { runtime: WebAppRuntime }) {
  return (
    <ErrorBoundary authStore={runtime.authStore}>
      <AppRuntimeProvider runtime={runtime}>
        <QueryProvider client={runtime.queryClient}>
          <AppContent runtime={runtime} />
        </QueryProvider>
      </AppRuntimeProvider>
    </ErrorBoundary>
  );
}
