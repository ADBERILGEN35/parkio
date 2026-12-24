import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SelectedMunicipalFacilityPreview } from './SelectedMunicipalFacilityPreview';
import { makeMunicipalFacility } from '@/test/municipalFixtures';
import { renderWithProviders, withLocale } from '@/test/utils';

describe('SelectedMunicipalFacilityPreview', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows normalized data source without field provenance', () => {
    const onClose = vi.fn();
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility()}
        distanceMeters={420}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('selected-municipal-facility-preview')).toBeInTheDocument();
    expect(screen.getByText('Konak Otopark')).toBeInTheDocument();
    expect(screen.getByText('OpenStreetMap')).toBeInTheDocument();
    expect(screen.getByText('Static facility information')).toBeInTheDocument();
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent(
      'Live occupancy is not shared',
    );
    expect(screen.queryByText('Field provenance')).not.toBeInTheDocument();
    expect(screen.queryByText('Alan kaynağı')).not.toBeInTheDocument();
    expect(screen.queryByText('ATTRIBUTION')).not.toBeInTheDocument();
    expect(screen.queryByText('COORDINATES')).not.toBeInTheDocument();
    expect(screen.queryByText(/Geofabrik/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Close preview'));
    expect(onClose).toHaveBeenCalled();
  });

  it.each([
    ['only OpenStreetMap', { contributingSourceKeys: ['osm-geofabrik-turkey'] }, false],
    ['a source without a name', { contributingSourceKeys: null, sourceLabel: 'Somebody' }, false],
    ['a municipality', { contributingSourceKeys: ['izmir-izum-otoparklar'] }, true],
    ['a municipality and OpenStreetMap', { contributingSourceKeys: ['osm-geofabrik-turkey', 'konya-bb-otopark-bilgileri'] }, true],
    ['a municipality, by its label alone', { contributingSourceKeys: null, sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM' }, true],
  ])('calls a car park municipal only with a municipal source: %s (LK-26)', (_source, facility, municipal) => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={makeMunicipalFacility(facility)} onClose={() => undefined} />,
    );
    expect(screen.getByTestId('facility-kind')).toHaveTextContent(municipal ? /Municipal parking$/ : /Car park$/);
    expect(screen.getByTestId('selected-municipal-facility-preview')).toHaveAccessibleName(
      municipal ? /^Selected municipal facility: / : /^(?!.*municipal)/i,
    );
  });

  it('gives a car park without a name and address no municipal name it has no source for (LK-26)', () => {
    const nameless = { displayName: null, addressText: null };
    renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={makeMunicipalFacility(nameless)} onClose={() => undefined} />,
    );
    expect(screen.queryByText('Municipal parking facility')).not.toBeInTheDocument();
  });

  it('does not offer claim or community spot actions', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility()}
        onClose={() => undefined}
      />,
    );
    expect(screen.queryByText(/claim/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/View spot details/i)).not.toBeInTheDocument();
  });

  it('shows multi-source labels in deterministic order', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({
          contributingSourceKeys: ['osm-geofabrik-turkey', 'izmir-izum-otoparklar'],
          sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
        })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('Data sources')).toBeInTheDocument();
    expect(
      screen.getByText('İzmir Büyükşehir Belediyesi / İZUM · OpenStreetMap'),
    ).toBeInTheDocument();
  });

  it.each([
    ['en', 'Data source', 'İzmir Büyükşehir Belediyesi / İZELMAN (street parking)'],
    ['tr', 'Veri kaynağı', 'İzmir Büyükşehir Belediyesi / İZELMAN (yol kenarı)'],
  ] as const)('names the source of a street, which Explore gives by its label alone, %s (DQ-11)', async (locale, heading, source) => {
    await withLocale(locale);
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({
          facilityType: 'ON_STREET',
          contributingSourceKeys: null,
          sourceLabel: 'İZELMAN roadside',
        })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText(heading).closest('div')).toHaveTextContent(source);
  });

  it.each([
    ['UNKNOWN', 'help', 'Access unknown'],
    ['PUBLIC', 'lock_open', 'Public access'],
    ['PRIVATE', 'lock', 'Private'],
  ] as const)('puts no padlock beside an access that nobody knows: %s (DQ-14)', (accessClassification, icon, text) => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({ accessClassification })}
        onClose={() => undefined}
      />,
    );
    const access = screen.getByTestId('municipal-access-restriction');
    expect(access.querySelector('[aria-hidden]')?.textContent).toBe(icon);
    expect(access).toHaveTextContent(text);
  });

  it.each([
    ['tr', 'Herkese açık'],
    ['en', 'Open to the public'],
  ] as const)('says that a car park with access until further notice is open to everybody, %s (AY-1)', async (locale, text) => {
    await withLocale(locale);
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({ accessClassification: 'PERMISSIVE' })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-access-restriction')).toHaveTextContent(text);
  });

  it.each([
    ['en', '2022-11-25', 'City list, November 2022'],
    ['tr', '2022-11-25', 'Belediye listesi, Kasım 2022'],
    // The first of a month belongs to it in every time zone.
    ['tr', '2022-12-01', 'Belediye listesi, Aralık 2022'],
    ['en', 'soon', 'Static facility information'],
  ] as const)('says how old the list of the city is, %s %s (DQ-4)', async (locale, sourceListDate, text) => {
    await withLocale(locale);
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({ sourceListDate })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(text);
  });

  it('says when the car park is open and whether it costs something (question a)', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({ openingHours: { opens: '08:00', closes: '22:00' }, firstFreeMinutes: 15 })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('Opening hours').nextElementSibling).toHaveTextContent(/^08:00–22:00$/);
    expect(screen.getByText('Payment').nextElementSibling).toHaveTextContent('First 15 min free');
  });

  it('has no line for hours and payment that the city does not give (question a)', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={makeMunicipalFacility()} onClose={() => undefined} />,
    );
    expect(screen.queryByText('Opening hours')).not.toBeInTheDocument();
    expect(screen.queryByText('Payment')).not.toBeInTheDocument();
  });

  it.each([
    ['en', 'Open in maps'],
    ['tr', 'Haritalarda aç'],
  ] as const)('opens its position on an outside map, without an account, %s (question c)', async (locale, name) => {
    await withLocale(locale);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={makeMunicipalFacility()} onClose={() => undefined} />,
    );
    const button = screen.getByTestId('municipal-facility-open-in-maps');
    expect(button).toHaveTextContent(name);
    expect(button).toHaveAccessibleName(expect.stringMatching(new RegExp(`^${name}: `)));

    fireEvent.click(button);

    expect(open).toHaveBeenCalledExactlyOnceWith(
      'https://www.openstreetmap.org/?mlat=38.4237&mlon=27.1428#map=18/38.4237/27.1428',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('leads from the source line to the credits of the data (DQ-13)', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={makeMunicipalFacility()} distanceMeters={null} onClose={() => undefined} />,
    );
    expect(screen.getByText('OpenStreetMap').closest('dd')).toHaveTextContent('Data sources and licences');
  });

  it('links to the dedicated municipal facility detail route', () => {
    const facility = makeMunicipalFacility();
    renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={facility} onClose={() => undefined} />,
    );
    expect(screen.getByTestId('municipal-facility-view-details')).toHaveAttribute(
      'href',
      `/facilities/${facility.id}`,
    );
  });

  it.each([
    ['link', undefined],
    ['button', () => undefined],
  ])('stays green under the mouse, where its white words can be read: as a %s (LK-6)', (_, onViewDetails) => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility()}
        onClose={() => undefined}
        onViewDetails={onViewDetails}
      />,
    );
    const details = screen.getByTestId('municipal-facility-view-details');
    expect(details).toHaveClass('text-on-secondary', 'hover:bg-secondary/90');
    // The mint one: white words on it had a contrast of 1.33:1.
    expect(details).not.toHaveClass('hover:bg-secondary-container');
  });

  it('hands the distance and the map query to the detail page without putting them in the link', () => {
    const facility = makeMunicipalFacility();
    const { router } = renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={facility}
        distanceMeters={650.4}
        onClose={() => undefined}
      />,
      { initialEntries: ['/map?lat=38.46&lng=27.21&place=Bornova'] },
    );
    const link = screen.getByTestId('municipal-facility-view-details');
    // A copied link must not show its reader the sender's distance.
    expect(link).toHaveAttribute('href', `/facilities/${facility.id}`);

    fireEvent.click(link);

    expect(router.state.location.pathname).toBe(`/facilities/${facility.id}`);
    expect(router.state.location.state).toEqual({
      mapSearch: '?lat=38.46&lng=27.21&place=Bornova',
      distanceMeters: 650.4,
    });
  });

  it('shows live İZUM availability distinctly from static OSM', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({
          contributingSourceKeys: ['izmir-izum-otoparklar'],
          sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
          availableSpaces: 42,
          capacityTotal: 100,
          freshness: 'LIVE',
          availabilityFreshness: 'LIVE',
          availabilitySource: 'izmir-izum-otoparklar',
        })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent('Live occupancy');
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent('42 open / 100 spaces');
  });

  it('groups the capacity it still knows when the reading is out of date (LK-17)', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({
          availableSpaces: 1018,
          capacityTotal: 1240,
          freshness: 'STALE',
          availabilityFreshness: 'STALE',
        })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent('Capacity: 1,240');
  });

  it.each([
    ['UNAVAILABLE', 'Live occupancy is not shared · Capacity: 888'],
    ['INVALID', 'Live occupancy could not be validated · Capacity: 888'],
  ] as const)('says how many places a car park has without a reading, %s (DQ-8)', (freshness, copy) => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({ capacityTotal: 888, freshness, availabilityFreshness: freshness })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent(copy);
  });

  it('calls a full car park full, and only while the reading holds (E2E-WB-29)', () => {
    const full = makeMunicipalFacility({
      availableSpaces: 0,
      capacityTotal: 60,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
    });
    const { unmount } = renderWithProviders(
      <SelectedMunicipalFacilityPreview facility={full} onClose={() => undefined} />,
    );
    expect(screen.getByTestId('municipal-full')).toHaveTextContent('Full');
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent('Full · Capacity: 60');
    const liveTone = screen.getByTestId('municipal-full').className;

    unmount();
    // An ageing "full" is no longer certain, and does not look as if it were.
    const aging = renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={{ ...full, availabilityFreshness: 'AGING' }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-full').className).not.toBe(liveTone);

    aging.unmount();
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={{ ...full, availabilityFreshness: 'STALE' }}
        onClose={() => undefined}
      />,
    );
    expect(screen.queryByTestId('municipal-full')).not.toBeInTheDocument();
    expect(screen.getByTestId('municipal-availability-copy')).not.toHaveTextContent('Full');
  });

  it('shows stale-live copy for İZUM STALE, not static-source copy', () => {
    renderWithProviders(
      <SelectedMunicipalFacilityPreview
        facility={makeMunicipalFacility({
          contributingSourceKeys: ['izmir-izum-otoparklar'],
          sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
          availableSpaces: null,
          capacityTotal: 133,
          freshness: 'STALE',
          availabilityFreshness: null,
        })}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(
      'Live data temporarily out of date',
    );
    expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent(
      'The number of free spaces is not known right now',
    );
    expect(screen.queryByText('Static facility information')).not.toBeInTheDocument();
  });
  describe('aged live occupancy (#669)', () => {
    const observedAt = '2026-11-30T10:00:00Z';
    const observedMs = Date.parse(observedAt);
    const liveIzum = makeMunicipalFacility({
      contributingSourceKeys: ['izmir-izum-otoparklar'],
      sourceLabel: 'Izmir Buyuksehir Belediyesi / IZUM',
      availableSpaces: 42,
      capacityTotal: 100,
      freshness: 'LIVE',
      availabilityFreshness: 'LIVE',
      availabilitySource: 'izmir-izum-otoparklar',
      lastUpdatedAt: observedAt,
      availabilityObservationTimestamp: observedAt,
    });

    // The response arrived as the reading was observed (synced clocks).
    const clockAt = (elapsedMs: number) => ({
      nowMs: observedMs + elapsedMs,
      receivedAtMs: observedMs,
    });

    it('shows how old the live observation is', () => {
      renderWithProviders(
        <SelectedMunicipalFacilityPreview
          facility={liveIzum}
          freshnessClock={clockAt(2 * 60_000)}
          onClose={() => undefined}
        />,
      );
      expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(
        'Live occupancy · 2m ago',
      );
      expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent(
        '42 open / 100 spaces',
      );
    });

    describe('of a car park that the city calls closed (DQ-1)', () => {
      const closed = {
        ...liveIzum,
        capacityTotal: 120,
        openState: 'CLOSED' as const,
        availableSpaces: null,
        freshness: 'UNAVAILABLE' as const,
        availabilityFreshness: 'UNAVAILABLE' as const,
      };

      it.each([
        ['en', 'OFF_STREET', 'Closed now', 'Capacity: 120'],
        ['tr', 'OFF_STREET', 'Şu anda kapalı', '120 kapasite'],
        ['en', 'ON_STREET', 'Not in service now', 'Capacity: 120'],
        ['tr', 'ON_STREET', 'Şu anda hizmet vermiyor', '120 kapasite'],
      ] as const)('says so in place of the access and the occupancy, %s %s', async (locale, facilityType, says, capacity) => {
        await withLocale(locale);
        renderWithProviders(
          <SelectedMunicipalFacilityPreview
            facility={{ ...closed, facilityType }}
            freshnessClock={clockAt(60_000)}
            onClose={() => undefined}
          />,
        );
        expect(screen.getByTestId('municipal-closed')).toHaveTextContent(says);
        expect(screen.queryByTestId('municipal-access-restriction')).not.toBeInTheDocument();
        expect(screen.queryByTestId('municipal-occupancy-status')).not.toBeInTheDocument();
        expect(screen.getByTestId('municipal-availability-copy').textContent).toBe(capacity);
      });

      it('is not called open around the clock at the same time (question a)', () => {
        renderWithProviders(
          <SelectedMunicipalFacilityPreview
            facility={{ ...closed, openAroundTheClock: true }}
            freshnessClock={clockAt(60_000)}
            onClose={() => undefined}
          />,
        );
        expect(screen.getByTestId('municipal-closed')).toBeInTheDocument();
        expect(screen.queryByText('Open 24 hours')).not.toBeInTheDocument();
      });

      it('does not say so on the word of an old reading', () => {
        renderWithProviders(
          <SelectedMunicipalFacilityPreview
            facility={closed}
            freshnessClock={clockAt(16 * 60_000)}
            onClose={() => undefined}
          />,
        );
        expect(screen.queryByTestId('municipal-closed')).not.toBeInTheDocument();
        expect(screen.getByTestId('municipal-access-restriction')).toHaveTextContent('Public access');
        expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(
          'Live data temporarily out of date · 16m ago',
        );
      });
    });

    it('stops presenting live numbers once the observation is older than the bound', () => {
      renderWithProviders(
        <SelectedMunicipalFacilityPreview
          facility={liveIzum}
          freshnessClock={clockAt(16 * 60_000)}
          onClose={() => undefined}
        />,
      );
      expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(
        'Live data temporarily out of date · 16m ago',
      );
      const copy = screen.getByTestId('municipal-availability-copy');
      expect(copy).toHaveTextContent('The number of free spaces is not known right now');
      expect(copy).not.toHaveTextContent('42 open');
    });

    it.each([
      ['tr', 23 * 60, /Canlı veri geçici olarak güncel değil · 23 sa\. önce$/],
      ['tr', 43 * 24 * 60, /Belediye bu otopark için veri göndermiyor · 43 gün önce güncellendi$/],
      ['en', 43 * 24 * 60, /The city is not sending data for this car park · Updated 43d ago$/],
    ] as const)('calls a gap of weeks no longer temporary, %s after %i minutes (DQ-12)', async (locale, minutes, text) => {
      await withLocale(locale);
      const receivedAtMs = observedMs + minutes * 60_000;
      renderWithProviders(
        <SelectedMunicipalFacilityPreview
          facility={{ ...liveIzum, availableSpaces: null, freshness: 'STALE', availabilityFreshness: 'STALE' }}
          freshnessClock={{ nowMs: receivedAtMs, receivedAtMs }}
          onClose={() => undefined}
        />,
      );
      const status = screen.getByTestId('municipal-occupancy-status');
      expect(status).toHaveTextContent(text);
    });

    it('does not say that the city stopped where it never sent a number: the time is that of the import', () => {
      const receivedAtMs = observedMs + 43 * 24 * 60 * 60_000;
      renderWithProviders(
        <SelectedMunicipalFacilityPreview
          facility={{
            ...liveIzum,
            availableSpaces: null,
            freshness: 'UNAVAILABLE',
            availabilityFreshness: 'UNAVAILABLE',
            availabilityObservationTimestamp: null,
          }}
          freshnessClock={{ nowMs: receivedAtMs, receivedAtMs }}
          onClose={() => undefined}
        />,
      );
      expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent(/Static facility information$/);
    });

    it('keeps a reading the server just called live, live on a device clock 20 min ahead', () => {
      const receivedAtMs = observedMs + 21 * 60_000;
      renderWithProviders(
        <SelectedMunicipalFacilityPreview
          facility={liveIzum}
          freshnessClock={{ nowMs: receivedAtMs, receivedAtMs }}
          onClose={() => undefined}
        />,
      );
      expect(screen.getByTestId('municipal-occupancy-status')).toHaveTextContent('Live occupancy');
      expect(screen.getByTestId('municipal-availability-copy')).toHaveTextContent(
        '42 open / 100 spaces',
      );
    });
  });
});
