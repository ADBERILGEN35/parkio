import { StyleSheet } from 'react-native';
import { fireEvent } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos } from '@/test/screenReader';
import { PublicExploreSummary } from '../PublicExploreSummary';

describe('PublicExploreSummary contextual copy', () => {
  it('A: user-location origin uses near-you municipal copy', () => {
    const { getByText, queryByText } = renderWithProviders(
      <PublicExploreSummary
        visible
        loading={false}
        error={null}
        visibleCount={5}
        origin="user-location"
      />,
    );
    expect(getByText('Konumunuza yakın 5 belediye otoparkı')).toBeTruthy();
    expect(queryByText(/^5 otopark$/)).toBeNull();
    expect(queryByText(/^5 belediye otoparkı$/)).toBeNull();
  });

  it('B/C: area origin (destination or fallback) uses in-area copy', () => {
    const { getByText, queryByText } = renderWithProviders(
      <PublicExploreSummary
        visible
        loading={false}
        error={null}
        visibleCount={5}
        origin="area"
      />,
    );
    expect(getByText('Bu bölgede 5 belediye otoparkı')).toBeTruthy();
    expect(queryByText(/Konumunuza yakın/)).toBeNull();
  });

  // AY-16
  it('says a new number once, and nothing when it comes back from behind the search', () => {
    const said = listenOnIos();
    const summary = (visibleCount: number, visible = true) => (
      <PublicExploreSummary visible={visible} loading={false} error={null} visibleCount={visibleCount} origin="area" />
    );
    const view = renderWithProviders(summary(5));
    view.rerender(summary(5));
    view.rerender(summary(5, false));
    view.rerender(summary(5));
    expect(said()).toEqual(['Bu bölgede 5 belediye otoparkı']);
    view.rerender(summary(7));
    expect(said()).toEqual(['Bu bölgede 5 belediye otoparkı', 'Bu bölgede 7 belediye otoparkı']);
    jest.restoreAllMocks();
  });

  it('F/G: community supporting line only when aggregate non-null', () => {
    const onCommunity = jest.fn();
    const { getByText, queryByText, rerender } = renderWithProviders(
      <PublicExploreSummary
        visible
        loading={false}
        error={null}
        visibleCount={3}
        origin="area"
        communitySpotCountInScope={12}
        onCommunityPress={onCommunity}
      />,
    );
    expect(getByText('12 topluluk park yeri de mevcut')).toBeTruthy();
    fireEvent.press(getByText('12 topluluk park yeri de mevcut'));
    expect(onCommunity).toHaveBeenCalledTimes(1);

    rerender(
      <PublicExploreSummary
        visible
        loading={false}
        error={null}
        visibleCount={3}
        origin="area"
        communitySpotCountInScope={null}
        onCommunityPress={onCommunity}
      />,
    );
    expect(queryByText(/topluluk park yeri/)).toBeNull();
    expect(queryByText(/0 topluluk/)).toBeNull();
  });

  it('I/J: hiddenCount > 0 shows pressable +N AuthGate action', () => {
    const onHidden = jest.fn();
    const { getByText, queryByText } = renderWithProviders(
      <PublicExploreSummary
        visible
        loading={false}
        error={null}
        visibleCount={5}
        origin="user-location"
        municipalHiddenCount={3}
        onMunicipalHiddenPress={onHidden}
      />,
    );
    expect(getByText('+3 otopark daha')).toBeTruthy();
    fireEvent.press(getByText('+3 otopark daha'));
    expect(onHidden).toHaveBeenCalledTimes(1);
    expect(queryByText(/\+3 daha$/)).toBeNull();
  });
});

describe('PublicExploreSummary failures', () => {
  const show = (error: 'error' | 'offline') =>
    renderWithProviders(
      <PublicExploreSummary visible loading={false} error={error} visibleCount={0} origin="area" />,
    );

  // CT-5: "error" is always an answer of the server, so the phone is online.
  it('does not blame the connection for a failure of the server', () => {
    const { queryByText, getByText } = show('error');
    expect(getByText('Otoparklar yüklenemedi.')).toBeTruthy();
    expect(queryByText(/Bağlantı/)).toBeNull();
  });

  it('names the missing connection when the phone is offline', () => {
    expect(show('offline').getByText('Çevrimdışısınız. Bağlantınız gelince tekrar deneyin.')).toBeTruthy();
  });
});

describe('PublicExploreSummary retry', () => {
  it('offers the retry after a failed load as a real button', () => {
    const onRetry = jest.fn();
    const { getByRole } = renderWithProviders(
      <PublicExploreSummary
        visible
        loading={false}
        error="error"
        visibleCount={0}
        origin="area"
        onRetry={onRetry}
      />,
    );
    const retry = getByRole('button', { name: 'Tekrar dene' });
    // A text link with no padding is far below the 44 pt touch target.
    expect(StyleSheet.flatten(retry.props.style).height).toBeGreaterThanOrEqual(44);
    fireEvent.press(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
