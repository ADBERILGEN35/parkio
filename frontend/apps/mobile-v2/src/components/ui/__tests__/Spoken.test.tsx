import { useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { fireEvent, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import { AppText } from '../AppText';
import { Spoken, SpokenText } from '../Spoken';
import { PageInFront, sentences, useNews, useReaderFocus } from '../announce';

afterEach(() => jest.restoreAllMocks());

describe('a text that is said', () => {
  it('is a live region of its own, and announced on iOS, where there are none', () => {
    const said = listenOnIos();
    renderWithProviders(<SpokenText>Fotoğraf hazır.</SpokenText>);
    const text = screen.getByText('Fotoğraf hazır.');
    expect(liveRegionOf(text) === text).toBe(true);
    expect(said()).toEqual(['Fotoğraf hazır.']);
  });

  it('is left to the live region on Android, which would be a second time otherwise', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const said = listenOnIos();
    renderWithProviders(<SpokenText>Fotoğraf hazır.</SpokenText>);
    expect(liveRegionOf(screen.getByText('Fotoğraf hazır.'))).not.toBeNull();
    expect(said()).toEqual([]);
  });

  it('is not said again when the page is drawn again, and is when it changes', () => {
    const said = listenOnIos();
    const { rerender } = renderWithProviders(<SpokenText>Bir</SpokenText>);
    rerender(<SpokenText>Bir</SpokenText>);
    rerender(<SpokenText>İki</SpokenText>);
    rerender(<SpokenText>İki</SpokenText>);
    expect(said()).toEqual(['Bir', 'İki']);
  });

  it('waits for what is being said, so that both of two messages are heard', () => {
    listenOnIos();
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    announce.mockClear();
    renderWithProviders(<SpokenText>Fotoğraf hazır.</SpokenText>);
    expect(announce).toHaveBeenCalledWith('Fotoğraf hazır.', { queue: true });
  });

  it('says of a value that stands there from the start only what it becomes, the newest first', () => {
    const said = listenOnIos();
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    announce.mockClear();
    const { rerender } = renderWithProviders(<SpokenText onlyChanges>18:00</SpokenText>);
    expect(said()).toEqual([]);
    expect(liveRegionOf(screen.getByText('18:00'))).toBeNull();

    rerender(<SpokenText onlyChanges>18:15</SpokenText>);
    expect(liveRegionOf(screen.getByText('18:15'))).not.toBeNull();
    // Back to the first value is a change as well.
    rerender(<SpokenText onlyChanges>18:00</SpokenText>);
    expect(said()).toEqual(['18:15', '18:00']);
    expect(announce).toHaveBeenLastCalledWith('18:00', { queue: false });
  });

  it('is said by its name where that is not what is written', () => {
    const said = listenOnIos();
    renderWithProviders(<SpokenText accessibilityLabel="18 dakika kaldı">18 dk</SpokenText>);
    expect(screen.getByText('18 dk')).toHaveAccessibleName('18 dakika kaldı');
    expect(said()).toEqual(['18 dakika kaldı']);
  });

  it('is silent while it is no news', () => {
    const said = listenOnIos();
    renderWithProviders(<SpokenText spoken={false}>%40</SpokenText>);
    expect(said()).toEqual([]);
    expect(liveRegionOf(screen.getByText('%40'))).toBeNull();
  });
});

describe('a box that is said', () => {
  it('is one element with all its texts, which are announced together on iOS', () => {
    const said = listenOnIos();
    renderWithProviders(
      <Spoken testID="box" message={sentences('Hakkınız doldu', 'Yarın yeniden deneyin.')}>
        <Text>Hakkınız doldu</Text>
        <Text>Yarın yeniden deneyin.</Text>
      </Spoken>,
    );
    const box = screen.getByTestId('box');
    expect(box.props).toMatchObject({ accessible: true, accessibilityLiveRegion: 'polite' });
    expect(box.props.accessibilityLabel).toBeUndefined();
    expect(said()).toEqual(['Hakkınız doldu. Yarın yeniden deneyin.']);
  });

  it('takes the message as its name when it shows no words', () => {
    const said = listenOnIos();
    const dots = (message: string) => (
      <Spoken testID="dots" message={message} wordless onlyChanges>
        <View />
      </Spoken>
    );
    const { rerender } = renderWithProviders(dots('Adım 1 / 3'));
    expect(screen.getByTestId('dots')).toHaveAccessibleName('Adım 1 / 3');
    expect(said()).toEqual([]);
    rerender(dots('Adım 2 / 3'));
    expect(said()).toEqual(['Adım 2 / 3']);
  });
});

describe('a page under another one', () => {
  it('says what came up there when it is in front again, and nothing that was said already', () => {
    const said = listenOnIos();
    const page = (inFront: boolean, text: string) => (
      <PageInFront.Provider value={inFront}>
        <SpokenText>{text}</SpokenText>
      </PageInFront.Provider>
    );
    const { rerender } = renderWithProviders(page(true, 'Sonuç yok.'));
    rerender(page(false, 'Sonuç yok.'));
    rerender(page(true, 'Sonuç yok.'));
    expect(said()).toEqual(['Sonuç yok.']);

    rerender(page(false, '3 sonuç'));
    expect(said()).toEqual(['Sonuç yok.']);
    rerender(page(true, '3 sonuç'));
    expect(said()).toEqual(['Sonuç yok.', '3 sonuç']);
  });
});

describe('a line that a sheet stands in front of', () => {
  function Summary({ line, covered }: { line: string; covered: boolean }) {
    const news = useNews(line, covered);
    return covered ? null : <SpokenText spoken={news}>{line}</SpokenText>;
  }

  it('is not said when it only comes back, but is when it has changed meanwhile', () => {
    const said = listenOnIos();
    const { rerender } = renderWithProviders(<Summary line="4 otopark" covered={false} />);
    rerender(<Summary line="4 otopark" covered />);
    rerender(<Summary line="4 otopark" covered={false} />);
    expect(liveRegionOf(screen.getByText('4 otopark'))).toBeNull();
    expect(said()).toEqual(['4 otopark']);

    rerender(<Summary line="4 otopark" covered />);
    rerender(<Summary line="5 otopark" covered={false} />);
    expect(liveRegionOf(screen.getByText('5 otopark'))).not.toBeNull();
    expect(said()).toEqual(['4 otopark', '5 otopark']);
  });

  it('is said when it is there for the first time', () => {
    const said = listenOnIos();
    const { rerender } = renderWithProviders(<Summary line="4 otopark" covered />);
    rerender(<Summary line="4 otopark" covered={false} />);
    expect(said()).toEqual(['4 otopark']);
  });
});

describe('the title of a page that takes the place of another one', () => {
  function End({ asked }: { asked?: boolean }) {
    const titleRef = useReaderFocus(asked);
    return (
      <AppText ref={titleRef} accessible variant="headlineMd">
        Paylaşıldı
      </AppText>
    );
  }
  function Steps({ asked }: { asked?: boolean }) {
    const [ended, setEnded] = useState(false);
    if (ended) return <End asked={asked} />;
    return (
      <Pressable accessibilityRole="button" onPress={() => setEnded(true)}>
        <Text>Paylaş</Text>
      </Pressable>
    );
  }

  it('gets the reader, which says it: it is not announced besides', () => {
    const said = listenOnIos();
    const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    move.mockClear();
    renderWithProviders(<Steps />);
    fireEvent.press(screen.getByRole('button', { name: 'Paylaş' }));
    expect(move).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith(expect.anything(), 'focus');
    expect(screen.getByRole('header', { name: 'Paylaşıldı' }).props.accessible).toBe(true);
    expect(said()).toEqual([]);
  });

  it('leaves the reader where it is when nobody asked for the page', () => {
    const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    move.mockClear();
    renderWithProviders(<Steps asked={false} />);
    fireEvent.press(screen.getByRole('button', { name: 'Paylaş' }));
    expect(move).not.toHaveBeenCalled();
  });

  describe('that comes with what the page loads', () => {
    function Loading({ loaded }: { loaded: boolean }) {
      const titleRef = useReaderFocus();
      return loaded ? (
        <AppText ref={titleRef} accessible variant="headlineMd">
          Paylaşıldı
        </AppText>
      ) : null;
    }
    const page = (loaded: boolean, inFront = true) => (
      <PageInFront.Provider value={inFront}>
        <Loading loaded={loaded} />
      </PageInFront.Provider>
    );

    it('gets the reader then, and not again when the page is covered and comes back', () => {
      const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockClear();
      const { rerender } = renderWithProviders(page(false));
      expect(move).not.toHaveBeenCalled();
      rerender(page(true));
      expect(move).toHaveBeenCalledTimes(1);
      rerender(page(true, false));
      rerender(page(true));
      expect(move).toHaveBeenCalledTimes(1);
    });

    it('leaves the reader on the page that covers this one, also on coming back', () => {
      const move = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockClear();
      const { rerender } = renderWithProviders(page(false));
      rerender(page(true, false));
      rerender(page(true));
      expect(move).not.toHaveBeenCalled();
    });
  });
});

describe('a title by its size', () => {
  it('is a heading, and a number of that size is not', () => {
    renderWithProviders(
      <>
        <AppText variant="headlineLg">Başlık</AppText>
        <AppText variant="headlineMd" tabular>
          42
        </AppText>
        <AppText variant="headlineMd" accessibilityRole="text">
          Seviye 2
        </AppText>
        <AppText variant="titleMd">Bölüm</AppText>
      </>,
    );
    expect(screen.getAllByRole('header')).toHaveLength(1);
    expect(screen.getByRole('header')).toHaveTextContent('Başlık');
  });
});
