import { act, cleanup, screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { PlaceJustLeftCard } from '../PlaceJustLeftCard';
import { usePlaceJustLeftStore } from '../placeJustLeftStore';
import { useShareSheetStore } from '../shareSheetStore';

const PLACE = { latitude: 38.4237, longitude: 27.1428 };
const place = () => usePlaceJustLeftStore.getState().place;
const passMinutes = (count: number) => act(() => jest.advanceTimersByTime(count * 60_000));

/** How the offer comes and goes on the map: placeJustLeft.test.tsx. */
describe('PlaceJustLeftCard', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse('2026-12-24T09:00:00Z') });
    useShareSheetStore.setState({ visible: false, entry: 'unknown' });
    usePlaceJustLeftStore.getState().forget();
    renderWithProviders(<PlaceJustLeftCard onScreen />);
    // The map has long been open when the driver leaves.
    passMinutes(60);
  });

  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const offer = () => act(() => usePlaceJustLeftStore.getState().offer(PLACE, Date.now()));

  it('is read out once, also where the system has no live regions', () => {
    const said = listenOnIos();
    offer();
    passMinutes(1);
    const words = 'Ayrıldığınız park yerini paylaşın. Yer hâlâ boşsa fotoğrafını çekin; konumu hazır.';
    expect(said()).toEqual([words]);
    expect(screen.getByTestId('place-just-left').props.accessibilityLiveRegion).toBe('polite');
  });

  it('is read out again for the next place, in the same words', () => {
    const said = listenOnIos();
    offer();
    passMinutes(2);
    offer();
    expect(said()).toHaveLength(2);
    expect(said()[1]).toBe(said()[0]);
  });

  it('forgets where the driver was after five minutes, not only the card', () => {
    offer();
    passMinutes(4.5);
    expect(place()?.at).toEqual(PLACE);
    passMinutes(1);
    expect(place()).toBeNull();
  });

  it('keeps it for the sheet opened with it, until that is closed without a photo', () => {
    offer();
    act(() => useShareSheetStore.getState().open('just-left'));
    passMinutes(6);
    expect(place()?.at).toEqual(PLACE);
    act(() => useShareSheetStore.getState().close());
    expect(place()).toBeNull();
  });

  it('does not keep it for a sheet opened elsewhere', () => {
    offer();
    act(() => useShareSheetStore.getState().open('tab-bar'));
    passMinutes(6);
    expect(place()).toBeNull();
  });
});
