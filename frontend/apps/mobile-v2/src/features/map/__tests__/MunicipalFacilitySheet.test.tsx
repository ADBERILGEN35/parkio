import type { MunicipalFacility } from '@parkio/types';
import React from 'react';
import { fireEvent } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MunicipalFacilitySheet } from '../MunicipalFacilitySheet';

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: jest.fn() }),
}));

jest.mock('expo-linking', () => ({
  openURL: jest.fn(async () => undefined),
}));

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactNative = require('react-native');
  const ReactLocal = require('react');
  return {
    __esModule: true,
    default: ReactLocal.forwardRef(({ children }: { children: React.ReactNode }, _ref: unknown) => (
      <ReactNative.View testID="municipal-sheet">{children}</ReactNative.View>
    )),
    BottomSheetScrollView: ({ children }: { children: React.ReactNode }) => (
      <ReactNative.ScrollView>{children}</ReactNative.ScrollView>
    ),
  };
});

function makeFacility(overrides: Partial<MunicipalFacility> = {}): MunicipalFacility {
  return {
    id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
    displayName: 'Konak Otopark',
    operatorName: null,
    facilityType: 'OFF_STREET',
    addressText: 'Konak, İzmir',
    latitude: 38.4237,
    longitude: 27.1428,
    capacityTotal: 120,
    availableSpaces: null,
    occupiedSpaces: null,
    freshness: 'UNAVAILABLE',
    attribution: 'OpenStreetMap contributors',
    sourceLabel: 'OpenStreetMap',
    lastUpdatedAt: '2026-08-05T12:00:00Z',
    contributingSourceKeys: ['osm-geofabrik-turkey'],
    selectedFieldProvenanceSummary: {
      ATTRIBUTION: 'osm-geofabrik-turkey',
      COORDINATES: 'osm-geofabrik-turkey',
    },
    registryConfidenceOrReviewStatus: null,
    availabilitySource: null,
    availabilityFreshness: 'UNAVAILABLE',
    availabilityObservationTimestamp: null,
    ...overrides,
  };
}

describe('MunicipalFacilitySheet', () => {
  it('renders live İZUM available capacity without raw source keys', () => {
    const { getByText, queryByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({
          availableSpaces: 4,
          occupiedSpaces: 16,
          capacityTotal: 20,
          freshness: 'LIVE',
          availabilityFreshness: 'LIVE',
          contributingSourceKeys: ['izmir-izum-otoparklar'],
          sourceLabel: 'IZUM',
        })}
        distanceMeters={250}
        onClose={jest.fn()}
      />,
    );

    expect(getByText('Konak Otopark')).toBeTruthy();
    expect(getByText(/İzmir Büyükşehir Belediyesi \/ İZUM/)).toBeTruthy();
    expect(getByText('4')).toBeTruthy();
    expect(queryByText(/osm-geofabrik/)).toBeNull();
    expect(queryByText(/izmir-izum/)).toBeNull();
    expect(queryByText('38.4237')).toBeNull();
    expect(queryByText('Detayları gör')).toBeNull();
  });

  it('shows stale İZUM copy without numeric occupancy as current', () => {
    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({
          availableSpaces: null,
          capacityTotal: 59,
          freshness: 'STALE',
          availabilityFreshness: 'STALE',
          contributingSourceKeys: ['izmir-izum-otoparklar'],
        })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

    expect(getByText('Canlı veri geçici olarak güncel değil')).toBeTruthy();
  });

  it('shows OSM static copy', () => {
    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility()}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

    expect(getByText('Canlı doluluk paylaşılmıyor')).toBeTruthy();
    expect(getByText('OpenStreetMap')).toBeTruthy();
    expect(getByText('Konak, İzmir')).toBeTruthy();
  });

  it('exposes Open in Google Maps and optional detail CTA only when provided', () => {
    const onOpenDetail = jest.fn();
    const { getByText, queryByText, rerender } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility()}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText("Google Maps'te aç")).toBeTruthy();
    expect(queryByText('Detayları gör')).toBeNull();

    rerender(
      <MunicipalFacilitySheet
        facility={makeFacility()}
        distanceMeters={null}
        onClose={jest.fn()}
        onOpenDetail={onOpenDetail}
      />,
    );
    fireEvent.press(getByText('Detayları gör'));
    expect(onOpenDetail).toHaveBeenCalledWith('70db58f2-4cca-4010-9315-fa46b30fba1e');
  });

  it('authenticated path opens Google Maps URL via Linking', async () => {
    const Linking = jest.requireMock('expo-linking') as {
      openURL: jest.Mock;
    };
    Linking.openURL.mockClear();

    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility()}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

    fireEvent.press(getByText("Google Maps'te aç"));
    await Promise.resolve();
    await Promise.resolve();

    expect(Linking.openURL).toHaveBeenCalledTimes(1);
    const url = Linking.openURL.mock.calls[0][0] as string;
    expect(url).toMatch(/^https:\/\/www\.google\.com\/maps\/dir\/\?/);
    expect(url).toContain('api=1');
    expect(url).toContain('destination=');
    expect(url).not.toContain('openstreetmap.org');
  });

  it('anonymous AuthGate path does not call Linking.openURL', async () => {
    const Linking = jest.requireMock('expo-linking') as {
      openURL: jest.Mock;
    };
    Linking.openURL.mockClear();
    const onRequireAuthForGoogleMaps = jest.fn();

    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility()}
        distanceMeters={null}
        onClose={jest.fn()}
        onRequireAuthForGoogleMaps={onRequireAuthForGoogleMaps}
      />,
    );

    fireEvent.press(getByText("Google Maps'te aç"));
    await Promise.resolve();

    expect(onRequireAuthForGoogleMaps).toHaveBeenCalledWith({
      id: '70db58f2-4cca-4010-9315-fa46b30fba1e',
      latitude: 38.4237,
      longitude: 27.1428,
    });
    expect(Linking.openURL).not.toHaveBeenCalled();
  });
});

describe('MunicipalFacilitySheet access restriction (#683, MAP-06)', () => {
  it('shows a restricted facility as restricted before the user chooses it', () => {
    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({ accessClassification: 'RESIDENTS' })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('Yalnızca sakinler')).toBeTruthy();
  });

  it('says when access is unknown', () => {
    const { getByText, queryByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({ accessClassification: 'UNKNOWN' })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('Erişim bilinmiyor')).toBeTruthy();
    expect(queryByText('Herkese açık')).toBeNull();
  });
});
