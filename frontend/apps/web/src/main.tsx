import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderStartupFailure } from './app/startupFailure';
// Part of the entry script. Imported below, it is a chunk under the folding limit of vite.config.ts, and
// whether Rollup folds it into another start-up file or leaves it as one more request changes with
// unrelated code (WX-31).
import { registerServiceWorker } from './pwa/registerServiceWorker';
// A static import puts the stylesheet into the entry HTML, so it loads with the first scripts.
import './styles/index.css';

const container = document.getElementById('root')!;

async function bootstrap() {
  const [
    { App },
    { createWebAppRuntime },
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

  createRoot(container).render(
    <StrictMode>
      <App runtime={runtime} />
    </StrictMode>,
  );
}

// Nothing is on screen yet, and the app's error screen is one of the files that may be missing.
bootstrap().catch((error: unknown) => {
  renderStartupFailure(container);
  void import('./observability/errorReporting').then(
    ({ reportFrontendError }) => reportFrontendError(error),
    () => undefined,
  );
});
