import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  initProductAnalytics,
  resetProductAnalyticsForTests,
  setProductAnalyticsConsent,
  trackProductEvent,
  useLocalProductAnalyticsCapture,
} from './productAnalytics';

/** As a browser that blocks site storage: reading `localStorage` itself throws. */
function blockStorage() {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
}

describe('web productAnalytics with blocked storage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetProductAnalyticsForTests();
  });

  it('starts and tracks in memory', async () => {
    blockStorage();
    resetProductAnalyticsForTests();

    await expect(initProductAnalytics()).resolves.toBeUndefined();
    const capture = useLocalProductAnalyticsCapture();
    await setProductAnalyticsConsent('granted');
    trackProductEvent('map_ready');

    expect(capture.events.some((event) => event.name === 'map_ready')).toBe(true);
  });
});
