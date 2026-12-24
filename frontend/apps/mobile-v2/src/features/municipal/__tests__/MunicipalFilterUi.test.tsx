import { ScrollView, StyleSheet } from 'react-native';
import { fireEvent, screen, within } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import { DEFAULT_MUNICIPAL_MAP_FILTERS } from '../municipalFilterModel';
import { MunicipalFilterEntry, MunicipalFilterSheet } from '../MunicipalFilterSheet';
import { MunicipalSummaryBanner } from '../MunicipalSummaryBanner';

describe('MunicipalFilterSheet / entry / summary UI', () => {
  it('renders filter entry with active count', () => {
    const onPress = jest.fn();
    renderWithProviders(
      <MunicipalFilterEntry
        filters={{ ...DEFAULT_MUNICIPAL_MAP_FILTERS, source: 'izum', occupancy: 'live' }}
        onPress={onPress}
      />,
    );
    fireEvent.press(screen.getByLabelText(/Belediye filtreleri, 2 aktif|Municipal filters, 2 active/));
    expect(onPress).toHaveBeenCalled();
  });

  it('exposes source, occupancy, radius, layer, and reset without raw keys', () => {
    const onReset = jest.fn();
    renderWithProviders(
      <MunicipalFilterSheet
        visible
        onClose={jest.fn()}
        filters={{ ...DEFAULT_MUNICIPAL_MAP_FILTERS, source: 'osm', radiusMeters: 500 }}
        onLayerEnabledChange={jest.fn()}
        onSourceChange={jest.fn()}
        onOccupancyChange={jest.fn()}
        onRadiusChange={jest.fn()}
        onReset={onReset}
      />,
    );
    expect(screen.getByText('İzmir Büyükşehir Belediyesi / İZUM')).toBeTruthy();
    expect(screen.getByText('İstanbul Büyükşehir Belediyesi / İSPARK')).toBeTruthy();
    expect(screen.getByText('Ankara Büyükşehir Belediyesi / ANPARK')).toBeTruthy();
    expect(screen.getByText('OpenStreetMap')).toBeTruthy();
    expect(screen.queryByText(/izmir-izum/)).toBeNull();
    expect(screen.queryByText(/istanbul-ispark/)).toBeNull();
    expect(screen.queryByText(/ankara-anpark/)).toBeNull();
    expect(screen.queryByText(/osm-geofabrik/)).toBeNull();
    expect(screen.getByText(/Canlı doluluk|Live occupancy/)).toBeTruthy();
    expect(screen.getByText('Canlı bilgi yok')).toBeTruthy();
    expect(screen.getByText(/^İZUM ve İSPARK boş yer sayısını paylaşır/)).toBeTruthy();
    expect(screen.getByText('500 m')).toBeTruthy();
    fireEvent.press(screen.getByLabelText(/Filtreleri sıfırla|Reset filters/));
    expect(onReset).toHaveBeenCalled();
  });

  it('keeps every filter in reach and every label whole with large text on a small screen', () => {
    renderWithProviders(
      <MunicipalFilterSheet
        visible
        onClose={jest.fn()}
        filters={{ ...DEFAULT_MUNICIPAL_MAP_FILTERS, occupancy: 'live' }}
        onLayerEnabledChange={jest.fn()}
        onSourceChange={jest.fn()}
        onOccupancyChange={jest.fn()}
        onRadiusChange={jest.fn()}
        onReset={jest.fn()}
      />,
    );
    // The panel ran under the status bar and the gesture bar, and left nothing to close it with.
    expect(StyleSheet.flatten(screen.getByTestId('sheet-panel').props.style).flexShrink).toBe(1);
    // The test harness has a 47 px top inset.
    expect(StyleSheet.flatten(screen.getByTestId('sheet-backdrop-slot').props.style).minHeight).toBe(47 + 44);

    const list = within(screen.UNSAFE_getByType(ScrollView));
    expect(list.getByLabelText(/Filtreleri sıfırla|Reset filters/)).toBeOnTheScreen();
    for (const label of [/İSPARK$/, /^Canlı doluluk$|^Live occupancy$/, /^500 m$/]) {
      expect(list.getByText(label).props.numberOfLines).toBe(0);
    }
  });

  it('renders summary counts and capped total wording', () => {
    renderWithProviders(
      <MunicipalSummaryBanner
        visible
        summary={{ total: 50, live: 1, staticOnly: 47, staleLive: 0, closed: 2 }}
        emptyReason={null}
        resultLimitReached
        resultLimit={50}
      />,
    );
    expect(screen.getByText(/İlk 50|First 50/)).toBeTruthy();
    expect(screen.getByText(/1 canlı|1 with live/)).toBeTruthy();
    expect(screen.getByText('47 canlı bilgi vermiyor')).toBeTruthy();
    expect(screen.getByText('2 şu anda kapalı')).toBeTruthy();
  });

  // AY-16: iOS was told nothing, and Android read all of it again whenever a reading grew old.
  it('says how many car parks there are, and nothing when only their readings move or a sheet goes', () => {
    const said = listenOnIos();
    const banner = (numbers: object, visible = true) => (
      <MunicipalSummaryBanner
        visible={visible}
        summary={{ total: 4, live: 2, staticOnly: 2, staleLive: 0, closed: 0, ...numbers }}
        emptyReason={null}
        resultLimitReached={false}
        resultLimit={50}
      />
    );
    const view = renderWithProviders(banner({}));
    expect(liveRegionOf(screen.getByText('4 belediye otoparkı'))).not.toBeNull();
    expect(liveRegionOf(screen.getByText('2 canlı doluluk'))).toBeNull();

    view.rerender(banner({ live: 1, staleLive: 1 }));
    view.rerender(banner({ live: 1, staleLive: 1 }, false));
    view.rerender(banner({ live: 1, staleLive: 1 }));
    expect(liveRegionOf(screen.getByText('4 belediye otoparkı'))).toBeNull();
    expect(said()).toEqual(['4 belediye otoparkı']);

    view.rerender(banner({ total: 5 }));
    expect(said()).toEqual(['4 belediye otoparkı', '5 belediye otoparkı']);
    jest.restoreAllMocks();
  });

  // AY-19: the row was called a switch as well as the switch in it, and only one of the two could be pressed.
  it('has one switch for the layer', () => {
    const onLayerEnabledChange = jest.fn();
    renderWithProviders(
      <MunicipalFilterSheet
        visible
        onClose={jest.fn()}
        filters={DEFAULT_MUNICIPAL_MAP_FILTERS}
        onLayerEnabledChange={onLayerEnabledChange}
        onSourceChange={jest.fn()}
        onOccupancyChange={jest.fn()}
        onRadiusChange={jest.fn()}
        onReset={jest.fn()}
      />,
    );
    const layer = screen.getByRole('switch');
    expect(layer).toHaveAccessibleName('Belediye katmanı');
    fireEvent(layer, 'valueChange', false);
    expect(onLayerEnabledChange).toHaveBeenCalledWith(false);
  });

  it('renders filtered empty with reset', () => {
    const onReset = jest.fn();
    renderWithProviders(
      <MunicipalSummaryBanner
        visible
        summary={{ total: 0, live: 0, staticOnly: 0, staleLive: 0, closed: 0 }}
        emptyReason="filtered"
        resultLimitReached={false}
        resultLimit={50}
        showReset
        onResetFilters={onReset}
      />,
    );
    fireEvent.press(screen.getByRole('button', { name: /Filtreleri sıfırla|Reset filters/ }));
    expect(onReset).toHaveBeenCalled();
  });
});
