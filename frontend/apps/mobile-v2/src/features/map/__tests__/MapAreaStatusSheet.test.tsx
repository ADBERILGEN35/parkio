import { BackHandler, StyleSheet } from 'react-native';
import { act, fireEvent } from '@testing-library/react-native';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { areaStatusKey, MapAreaStatusSheet, useAreaStatusDismissal } from '../MapAreaStatusSheet';

describe('MapAreaStatusSheet', () => {
  it('renders collapsed initially with empty copy and share CTA', () => {
    const onShare = jest.fn();
    const { getByText, queryByText } = renderWithProviders(
      <MapAreaStatusSheet
        visible
        radiusLabel="500 m"
        lastRefreshedAt={new Date('2026-07-20T12:00:00Z')}
        onShare={onShare}
      />,
    );

    getByText('Bu bölgede henüz güncel boş yer bildirimi yok.');
    getByText('Park yeri paylaş');
    expect(queryByText('Bölge durumu')).toBeNull();

    fireEvent.press(getByText('Park yeri paylaş'));
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('collapses the expanded sheet with Android Back instead of leaving the screen', () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
    const { getAllByLabelText, queryByText } = renderWithProviders(
      <MapAreaStatusSheet
        visible
        radiusLabel="1 km"
        lastRefreshedAt={null}
        onShare={() => undefined}
      />,
    );
    expect(handlers).toHaveLength(0);
    fireEvent.press(getAllByLabelText('Genişlet')[0]);

    let handled: boolean | null | undefined;
    act(() => {
      handled = handlers.at(-1)?.();
    });

    expect(handled).toBe(true);
    expect(queryByText('Bölge durumu')).toBeNull();
    expect(handlers).toHaveLength(0);
    jest.restoreAllMocks();
  });

  it('writes the time as every other screen does, whatever the language of the phone', () => {
    const asPhone = jest.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue('02:05 PM');
    const view = renderWithProviders(
      <MapAreaStatusSheet
        visible
        radiusLabel="1 km"
        lastRefreshedAt={new Date(2026, 6, 20, 14, 5)}
        onShare={() => undefined}
      />,
    );
    fireEvent.press(view.getAllByLabelText('Genişlet')[0]);
    expect(view.getByText('14:05')).toBeTruthy();
    asPhone.mockRestore();
  });

  it('lets a text that is too long scroll, with the button outside it', () => {
    const view = renderWithProviders(
      <MapAreaStatusSheet visible radiusLabel="1 km" lastRefreshedAt={null} onShare={() => undefined} />,
    );
    fireEvent.press(view.getAllByLabelText('Genişlet')[0]);
    const scroll = view.getByTestId('map-area-status-scroll');
    expect(scroll).toContainElement(view.getByText(tr['map.empty.body']));
    expect(scroll).not.toContainElement(view.getByText('Park yeri paylaş'));
    expect(StyleSheet.flatten(scroll.props.style)).toMatchObject({ flexShrink: 1 });
  });

  // MB-19: at 200 % text size the button needs more than the 110 the collapsed sheet allowed.
  it('grows with its text while it is collapsed', () => {
    const view = renderWithProviders(
      <MapAreaStatusSheet visible radiusLabel="1 km" lastRefreshedAt={null} onShare={() => undefined} />,
    );
    let box = view.getByRole('button', { name: 'Park yeri paylaş' }).parent;
    for (; box && box.props.testID !== 'map-area-status-sheet'; box = box.parent) {
      expect(StyleSheet.flatten(box.props.style)?.maxHeight).toBeUndefined();
    }
    expect(box).not.toBeNull();
  });

  it('promises only what the map can show', () => {
    expect(tr['map.empty.body']).not.toMatch(/segment/i);
    expect(en['map.empty.body']).not.toMatch(/segment/i);
  });

  it('expands and collapses via the expand control', () => {
    const { getAllByLabelText, getByText, queryByText } = renderWithProviders(
      <MapAreaStatusSheet
        visible
        radiusLabel="1 km"
        lastRefreshedAt={new Date('2026-07-20T12:00:00Z')}
        onShare={() => undefined}
      />,
    );

    fireEvent.press(getAllByLabelText('Genişlet')[0]);
    getByText('Bölge durumu');
    getByText('Arama yarıçapı');
    getByText('1 km');

    fireEvent.press(getAllByLabelText('Daralt')[0]);
    expect(queryByText('Bölge durumu')).toBeNull();
  });

  // AY-9: the grip and the arrow beside the text were two stops with one name.
  it('opens and closes at one place for a screen reader, and by the grip for a finger', () => {
    const view = renderWithProviders(
      <MapAreaStatusSheet visible radiusLabel="1 km" lastRefreshedAt={null} onShare={() => undefined} />,
    );
    expect(view.getAllByRole('button', { name: 'Genişlet' })).toHaveLength(1);
    expect(view.queryByTestId('map-area-status-grip')).not.toBeOnTheScreen();

    fireEvent.press(view.getByTestId('map-area-status-grip', { includeHiddenElements: true }));
    expect(view.getByText('Bölge durumu')).toBeOnTheScreen();
    expect(view.getAllByRole('button', { name: 'Daralt' })).toHaveLength(1);
  });

  // AY-16: the button for a wider search goes with the answer, and nobody said what the answer was.
  it('says once that there is nothing further out either', () => {
    const said = listenOnIos();
    const sheet = (visible: boolean, wider: 'searching' | 'empty') => (
      <MapAreaStatusSheet
        visible={visible}
        radiusLabel="1 km"
        lastRefreshedAt={null}
        onShare={() => undefined}
        wider={wider}
        onSearchWider={() => undefined}
      />
    );
    const view = renderWithProviders(sheet(true, 'searching'));
    expect(said()).toEqual([]);
    view.rerender(sheet(true, 'empty'));
    const [answer] = said();
    expect(answer).toMatch(/ içinde de güncel boş yer bildirimi yok\.$/);
    // A pin was opened and closed again: the sheet comes back with an old answer.
    view.rerender(sheet(false, 'empty'));
    view.rerender(sheet(true, 'empty'));
    expect(view.getByText(answer!)).toBeOnTheScreen();
    expect(said()).toEqual([answer]);
    jest.restoreAllMocks();
  });

  it('respects session dismissal and stays hidden while remounted visible', () => {
    const { getByLabelText, queryByText, rerender } = renderWithProviders(
      <MapAreaStatusSheet
        visible
        radiusLabel={null}
        lastRefreshedAt={null}
        onShare={() => undefined}
      />,
    );

    fireEvent.press(getByLabelText('Kapat'));
    expect(queryByText('Bu bölgede henüz güncel boş yer bildirimi yok.')).toBeNull();

    rerender(
      <MapAreaStatusSheet
        visible={false}
        radiusLabel={null}
        lastRefreshedAt={null}
        onShare={() => undefined}
      />,
    );
    rerender(
      <MapAreaStatusSheet
        visible
        radiusLabel={null}
        lastRefreshedAt={null}
        onShare={() => undefined}
      />,
    );
    // Same component instance keeps dismissed=true for the screen session.
    expect(queryByText('Bu bölgede henüz güncel boş yer bildirimi yok.')).toBeNull();
  });

  it('hides when not visible (active map data)', () => {
    const { queryByText } = renderWithProviders(
      <MapAreaStatusSheet
        visible={false}
        radiusLabel="500 m"
        lastRefreshedAt={null}
        onShare={() => undefined}
      />,
    );
    expect(queryByText('Bu bölgede henüz güncel boş yer bildirimi yok.')).toBeNull();
  });
});

/** MMAP-18: one close used to hide the sheet for every empty area for the rest of the session. */
describe('MapAreaStatusSheet closed for one area', () => {
  const EMPTY = 'Bu bölgede henüz güncel boş yer bildirimi yok.';

  function Harness({ center }: { center: { lat: number; lng: number } | null }) {
    const status = useAreaStatusDismissal(areaStatusKey(center));
    return (
      <MapAreaStatusSheet
        visible
        radiusLabel={null}
        lastRefreshedAt={null}
        onShare={() => undefined}
        dismissed={status.dismissed}
        onDismiss={status.dismiss}
      />
    );
  }

  it('stays closed for the same centre and comes back, collapsed, for a new one', () => {
    const first = { lat: 38.41, lng: 27.12 };
    const { getByLabelText, getAllByLabelText, queryByText, getByText, rerender } = renderWithProviders(
      <Harness center={first} />,
    );
    fireEvent.press(getAllByLabelText('Genişlet')[0]);
    fireEvent.press(getByLabelText('Kapat'));
    expect(queryByText(EMPTY)).toBeNull();

    rerender(<Harness center={{ ...first }} />);
    expect(queryByText(EMPTY)).toBeNull();

    rerender(<Harness center={{ lat: 38.45, lng: 27.18 }} />);
    expect(getByText(EMPTY)).toBeTruthy();
    expect(queryByText('Bölge durumu')).toBeNull();
  });

  it('keys an area by its centre to about a metre', () => {
    expect(areaStatusKey(null)).toBeNull();
    expect(areaStatusKey({ lat: 38.410001, lng: 27.12 })).toBe(areaStatusKey({ lat: 38.41, lng: 27.120002 }));
    expect(areaStatusKey({ lat: 38.41, lng: 27.12 })).not.toBe(areaStatusKey({ lat: 38.4102, lng: 27.12 }));
  });
});
