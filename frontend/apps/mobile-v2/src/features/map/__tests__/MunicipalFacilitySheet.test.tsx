import type { MunicipalFacility } from '@parkio/types';
import React from 'react';
import { BackHandler } from 'react-native';
import * as Linking from 'expo-linking';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { writeJson } from '@/services/jsonStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { MunicipalFacilitySheet } from '../MunicipalFacilitySheet';

const mockToast = jest.fn();
jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: mockToast }),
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
  // MM-10
  it('calls a car park without a free place full, not live', () => {
    const { getByText, queryByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({
          availableSpaces: 0,
          occupiedSpaces: 20,
          capacityTotal: 20,
          freshness: 'LIVE',
          availabilityFreshness: 'LIVE',
        })}
        distanceMeters={250}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('Dolu')).toBeTruthy();
    expect(queryByText('Canlı')).toBeNull();
  });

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

  // DQ-8: 888 places or 25 looked the same.
  it.each([
    ['shares no count', 'UNAVAILABLE', 'Canlı doluluk paylaşılmıyor'],
    ['has sent nothing new', 'STALE', 'Canlı veri geçici olarak güncel değil'],
    ['sent a count that cannot be right', 'INVALID', 'Doluluk bilgisi kullanılamıyor'],
  ] as const)('says how many places a car park has that %s', (_what, freshness, sentence) => {
    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({ capacityTotal: 888, freshness, availabilityFreshness: freshness })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

    expect(getByText(sentence)).toBeTruthy();
    expect(getByText('888 kapasite')).toBeTruthy();
  });

  it.each([null, 0])('says nothing about a capacity that nobody knows (%s)', (capacityTotal) => {
    const { queryByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({ capacityTotal })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

    expect(queryByText(/kapasite/)).toBeNull();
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

  it('shows a permissive car park as open to everybody', () => {
    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({ accessClassification: 'PERMISSIVE' })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('Herkese açık')).toBeTruthy();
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

describe('MunicipalFacilitySheet ages cached live occupancy (#669)', () => {
  // Frozen clock: the screen passes its clock as `nowMs`; each case fixes it.
  const OBSERVED_AT = '2026-11-30T10:00:00Z';
  const OBSERVED_MS = Date.parse(OBSERVED_AT);
  const live = makeFacility({
    availableSpaces: 45,
    occupiedSpaces: 55,
    capacityTotal: 100,
    freshness: 'LIVE',
    availabilityFreshness: 'LIVE',
    availabilitySource: 'istanbul-ispark-parks',
    contributingSourceKeys: ['istanbul-ispark-parks'],
    sourceLabel: 'ISPARK',
    lastUpdatedAt: OBSERVED_AT,
    availabilityObservationTimestamp: OBSERVED_AT,
  });

  it('shows how old a live reading is', () => {
    const { getByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={live}
        freshnessClock={{ nowMs: OBSERVED_MS + 2 * 60_000, receivedAtMs: OBSERVED_MS }}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('45')).toBeTruthy();
    expect(getByText('Canlı')).toBeTruthy();
    expect(getByText('2 dk önce güncellendi')).toBeTruthy();
  });

  it('labels an aging reading as aging, not plain live (MAP-07)', () => {
    const { getByText, queryByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={live}
        freshnessClock={{ nowMs: OBSERVED_MS + 6 * 60_000, receivedAtMs: OBSERVED_MS }}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('Canlı (eskiyor)')).toBeTruthy();
    expect(queryByText('Canlı')).toBeNull();
    expect(getByText('6 dk önce güncellendi')).toBeTruthy();
  });

  it('stops showing live numbers once the reading is older than the freshness bound', () => {
    const { getByText, queryByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={live}
        freshnessClock={{ nowMs: OBSERVED_MS + 16 * 60_000, receivedAtMs: OBSERVED_MS }}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );
    expect(getByText('Güncel değil')).toBeTruthy();
    expect(getByText('Canlı veri geçici olarak güncel değil')).toBeTruthy();
    expect(queryByText('45')).toBeNull();
    expect(getByText('16 dk önce güncellendi')).toBeTruthy();
  });
});

/** DQ-1: a closed car park read "Herkese açık" and "Canlı doluluk paylaşılmıyor". */
describe('MunicipalFacilitySheet of a car park that is closed now', () => {
  const READ_AT = '2026-12-24T10:00:00Z';
  const closed = makeFacility({
    openState: 'CLOSED',
    accessClassification: 'PUBLIC',
    contributingSourceKeys: ['istanbul-ispark-parks'],
    lastUpdatedAt: READ_AT,
    availabilityObservationTimestamp: READ_AT,
  });
  const renderAt = (minutes: number, facility: MunicipalFacility) =>
    renderWithProviders(
      <MunicipalFacilitySheet
        facility={facility}
        freshnessClock={{ nowMs: Date.parse(READ_AT) + minutes * 60_000, receivedAtMs: Date.parse(READ_AT) }}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

  it.each([
    ['OFF_STREET', 'Şu anda kapalı'],
    ['ON_STREET', 'Şu anda hizmet vermiyor'],
  ] as const)('says so in place of the access and the occupancy (%s)', (facilityType, words) => {
    const { getByText, queryByText } = renderAt(1, { ...closed, facilityType });
    expect(getByText(words)).toBeTruthy();
    expect(getByText('120 kapasite')).toBeTruthy();
    expect(queryByText('Herkese açık')).toBeNull();
    expect(queryByText('Statik bilgi')).toBeNull();
    expect(queryByText('Canlı doluluk paylaşılmıyor')).toBeNull();
  });

  it('does not say so on the word of an old reading', () => {
    const { getByText, queryByText } = renderAt(16, closed);
    expect(queryByText('Şu anda kapalı')).toBeNull();
    expect(getByText('Güncel değil')).toBeTruthy();
    expect(getByText('16 dk önce güncellendi')).toBeTruthy();
    expect(getByText('Herkese açık')).toBeTruthy();
  });

  it('says nothing about it with a server that does not send it', () => {
    const { getByText, queryByText } = renderAt(1, { ...closed, openState: undefined });
    expect(queryByText(/kapalı/)).toBeNull();
    expect(getByText('Statik bilgi')).toBeTruthy();
    expect(getByText('Herkese açık')).toBeTruthy();
  });
});

/** DQ-11: Explore sends no source key, only the label with the Turkish İ. */
describe('MunicipalFacilitySheet of a street', () => {
  afterEach(() => writeJson('locale', 'tr'));

  it.each([
    ['tr', 'İzmir Büyükşehir Belediyesi / İZELMAN (yol kenarı) · 240 m'],
    ['en', 'İzmir Büyükşehir Belediyesi / İZELMAN (street parking) · 240 m'],
  ] as const)("names its source in the reader's language, with the distance after it (%s)", async (locale, line) => {
    await writeJson('locale', locale);
    const { findByText } = renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({
          facilityType: 'ON_STREET',
          sourceLabel: 'İZELMAN roadside',
          contributingSourceKeys: [],
        })}
        distanceMeters={240}
        onClose={jest.fn()}
      />,
    );
    // Cut to one line, the longer name would hide the distance.
    expect((await findByText(line)).props.numberOfLines).toBeUndefined();
  });
});

/** DQ-13: the licences of the data ask for a credit, and no screen gave one. */
describe('MunicipalFacilitySheet and the credits of its data', () => {
  const TITLE = { name: 'Veri kaynakları ve lisanslar' };
  const renderSheet = (overrides: Partial<MunicipalFacility> = {}) =>
    renderWithProviders(
      <MunicipalFacilitySheet facility={makeFacility(overrides)} distanceMeters={null} onClose={jest.fn()} />,
    );

  beforeEach(() => mockToast.mockClear());

  it('names the licences on request, each with its page', async () => {
    const { getByRole, getByText, queryByText } = renderSheet();
    expect(queryByText(/CC BY 4\.0/)).toBeNull();

    fireEvent.press(getByRole('button', { ...TITLE, expanded: false }));

    expect(getByRole('button', { ...TITLE, expanded: true })).toBeTruthy();
    expect(
      getByText("Veriler düzenlenerek gösterilir. Parkio'nun bu kurumlarla bir bağı yoktur."),
    ).toBeTruthy();
    for (const [name, url] of [
      ['İzmir Büyükşehir Belediyesi Açık Veri Lisansı (CC BY 4.0)', 'https://acikveri.bizizmir.com/tr/license'],
      ['İstanbul Büyükşehir Belediyesi Açık Veri Lisansı', 'https://data.ibb.gov.tr/license'],
      ['© OpenStreetMap katkıda bulunanlar (ODbL)', 'https://www.openstreetmap.org/copyright'],
    ] as const) {
      fireEvent.press(getByRole('link', { name }));
      await waitFor(() => expect(Linking.openURL).toHaveBeenLastCalledWith(url));
    }
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('says so when nothing on the phone opens the page', async () => {
    jest.mocked(Linking.openURL).mockRejectedValueOnce(new Error('no activity'));
    const { getByRole } = renderSheet();
    fireEvent.press(getByRole('button', TITLE));
    fireEvent.press(getByRole('link', { name: /OpenStreetMap/ }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith('Bağlantı açılamadı. Lütfen daha sonra yeniden deneyin.', 'error'),
    );
  });

  it('offers none where it names no source', () => {
    const { queryByRole } = renderSheet({ sourceLabel: 'Synthetic', contributingSourceKeys: [] });
    expect(queryByRole('button', TITLE)).toBeNull();
  });
});

/** DQ-4: a list of 2022 read like one of today. */
describe('MunicipalFacilitySheet of a car park from a list of the city', () => {
  const renderDated = (sourceListDate: string | null | undefined) =>
    renderWithProviders(
      <MunicipalFacilitySheet
        facility={makeFacility({
          contributingSourceKeys: ['izelman-open-parking-facilities'],
          sourceListDate,
        })}
        distanceMeters={null}
        onClose={jest.fn()}
      />,
    );

  it('says how old the list is', () => {
    expect(renderDated('2022-11-28').getByText('Belediye listesi, Kasım 2022')).toBeTruthy();
  });

  it.each([null, undefined, 'soon'])('says nothing for a day that nobody can read (%s)', (sourceListDate) => {
    expect(renderDated(sourceListDate).queryByText(/Belediye listesi/)).toBeNull();
  });
});

/** Product question (a). */
it('says when a car park is open and what the city says about paying', () => {
  const { getByText } = renderWithProviders(
    <MunicipalFacilitySheet
      facility={makeFacility({
        openingHours: { opens: '07:00', closes: '21:00' },
        openAroundTheClock: false,
        paid: true,
        firstFreeMinutes: 15,
      })}
      distanceMeters={null}
      onClose={jest.fn()}
    />,
  );
  expect(getByText('Her gün 07:00–21:00')).toBeTruthy();
  expect(getByText('Ücretli · İlk 15 dakika ücretsiz')).toBeTruthy();
});

describe('MunicipalFacilitySheet and the Android Back button', () => {
  afterEach(() => jest.restoreAllMocks());

  it('closes the open sheet instead of leaving the screen', () => {
    const handlers: Array<() => boolean | null | undefined> = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: jest.fn() };
    });
    const onClose = jest.fn();
    renderWithProviders(
      <MunicipalFacilitySheet facility={makeFacility()} distanceMeters={250} onClose={onClose} />,
    );

    expect(handlers.at(-1)?.()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves Back alone while no facility is shown', () => {
    const add = jest.spyOn(BackHandler, 'addEventListener');
    renderWithProviders(
      <MunicipalFacilitySheet facility={null} distanceMeters={null} onClose={jest.fn()} />,
    );
    expect(add).not.toHaveBeenCalled();
  });
});
