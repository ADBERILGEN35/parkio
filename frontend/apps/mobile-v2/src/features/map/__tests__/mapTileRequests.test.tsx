import React from 'react';
import { buildRasterStyle } from '@parkio/geo';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MapSurface } from '../MapSurface';
import { buildMapHtml, type MapHtmlColors } from '../mapHtml';

interface WebViewStubProps {
  source: { html: string; baseUrl?: string };
  applicationNameForUserAgent?: string;
}

let mockWebViewProps: WebViewStubProps | null = null;

jest.mock('react-native-webview', () => {
  const ReactLocal = require('react');
  const ReactNative = require('react-native');
  return {
    WebView: ReactLocal.forwardRef((props: WebViewStubProps, ref: React.Ref<unknown>) => {
      mockWebViewProps = props;
      ReactLocal.useImperativeHandle(ref, () => ({ injectJavaScript: jest.fn() }));
      return <ReactNative.View testID="webview" />;
    }),
  };
});
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.4.2', nativeBuildVersion: '17' }));

/** What the tile policy of OpenStreetMap asks of an app (operations.osmfoundation.org/policies/tiles). */
describe('map pictures from OpenStreetMap', () => {
  it('are requested with a name that says which app asks, and without a page address', () => {
    renderWithProviders(<MapSurface initialCenter={{ lat: 38.42, lng: 27.14 }} initialZoom={13} />);

    expect(mockWebViewProps?.applicationNameForUserAgent).toBe('Parkio/1.4.2 (+https://parkio.dev)');
    // An app sends no Referer; a base address would make the page send one.
    expect(mockWebViewProps?.source).not.toHaveProperty('baseUrl');
  });

  it('come from the one address the policy names, and the page may load no other', () => {
    const html = buildMapHtml({
      center: { lat: 38.42, lng: 27.14 },
      zoom: 13,
      mode: 'light',
      colors: {} as MapHtmlColors,
    });
    const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
    const allowed = (directive: string) =>
      policy
        .split(';')
        .map((part) => part.trim().split(/\s+/))
        .find(([name]) => name === directive)
        ?.slice(1);

    expect(buildRasterStyle().sources['osm-raster'].tiles).toEqual([
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    ]);
    expect(allowed('img-src')).toEqual(['data:', 'https://tile.openstreetmap.org']);
    expect(allowed('connect-src')).toEqual(['https://tile.openstreetmap.org']);
  });
});
