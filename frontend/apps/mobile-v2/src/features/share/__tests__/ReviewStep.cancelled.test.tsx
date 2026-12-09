import { fireEvent } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { ReviewStep } from '../steps/ReviewStep';
import { useShareDraftStore } from '../state/shareDraftStore';

describe('ReviewStep cancelled upload (#676 SHARE-05)', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
  });

  it('offers a retry for a cancelled upload instead of waiting for it', () => {
    useShareDraftStore.getState().setPhoto({ uri: '/doc/parkio-store/draft-photo-1.jpg', width: 100, height: 80 });
    useShareDraftStore.getState().setUpload('cancelled', 0);
    const onRetryUpload = jest.fn();

    const { getByText } = renderWithProviders(<ReviewStep onRetryUpload={onRetryUpload} />);

    expect(getByText('Yükleme iptal edildi')).toBeTruthy();
    fireEvent.press(getByText('Tekrar dene'));
    expect(onRetryUpload).toHaveBeenCalledTimes(1);
  });

  it('leads back to the photo step for a duplicate photo', () => {
    useShareDraftStore.getState().setPhoto({ uri: '/doc/parkio-store/draft-photo-1.jpg', width: 100, height: 80 });
    useShareDraftStore.getState().setStep('review');
    useShareDraftStore.getState().setUpload('duplicate', 0);

    const { getByText, queryByText } = renderWithProviders(<ReviewStep onRetryUpload={jest.fn()} />);

    expect(queryByText('Tekrar dene')).toBeNull();
    fireEvent.press(getByText('Fotoğrafı değiştir'));
    expect(useShareDraftStore.getState().step).toBe('photo');
  });
});
