import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { doubleClickOneControl } from './app/doubleClick';
import { pressEnterOnce } from './app/heldEnter';
import { renderStartupFailure } from './app/startupFailure';
// Static, unlike the parts below: the module imports nothing, so it cannot keep the failure screen away.
// With import() it was one more start-up file, alone or merged with an on-demand helper (WX-31).
import { registerServiceWorker } from './pwa/registerServiceWorker';
// A static import puts the stylesheet into the entry HTML, so it loads with the first scripts.
import './styles/index.css';

const container = document.getElementById('root')!;

pressEnterOnce();
doubleClickOneControl();

async function bootstrap() {
  const [
    { App },
    { createWebAppRuntime, firstPageLoaded, loadAuthPagesLater },
    { initFrontendErrorReporting },
    { initI18n },
    { initProductAnalytics },
  ] = await Promise.all([
    import('./App'),
    import('./app/runtime'),
    import('./observability/errorReporting'),
    import('./i18n'),
    import('./services/productAnalytics'),
  ]);

  await initI18n();
  await initProductAnalytics();
  const runtime = createWebAppRuntime();
  initFrontendErrorReporting(() => runtime.authStore.getState().isAuthenticated);
  registerServiceWorker();
  await firstPageLoaded(window.location.pathname);

  createRoot(container).render(
    <StrictMode>
      <App runtime={runtime} />
    </StrictMode>,
  );
  void loadAuthPagesLater();
}

// Nothing is on screen yet, and the app's error screen is one of the files that may be missing.
bootstrap().catch((error: unknown) => {
  renderStartupFailure(container);
  void import('./observability/errorReporting').then(
    ({ reportFrontendError }) => reportFrontendError(error),
    () => undefined,
  );
});
