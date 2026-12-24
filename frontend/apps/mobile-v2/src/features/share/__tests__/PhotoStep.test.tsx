import { fireEvent, waitFor } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { PhotoStep } from '../steps/PhotoStep';
import { useShareDraftStore } from '../state/shareDraftStore';

describe('PhotoStep preview source', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
  });

  it('updates the preview uri when the draft photo revision changes', async () => {
    useShareDraftStore.getState().setPhoto({
      uri: '/doc/parkio-store/draft-photo-1.jpg',
      width: 100,
      height: 80,
    });

    const { getByTestId } = renderWithProviders(
      <PhotoStep onRetake={() => {}} onPickGallery={() => {}} onCancelUpload={() => {}} onRetryUpload={() => {}} />,
    );

    expect(getByTestId('share-draft-photo').props.source.uri).toBe('/doc/parkio-store/draft-photo-1.jpg');

    useShareDraftStore.getState().setPhoto({
      uri: '/doc/parkio-store/draft-photo-2.jpg',
      width: 120,
      height: 90,
    });

    await waitFor(() => {
      expect(getByTestId('share-draft-photo').props.source.uri).toBe('/doc/parkio-store/draft-photo-2.jpg');
    });
  });
});

it('asks at the photo step to keep faces and readable plates out of the photo (PG-15)', () => {
  const { getByText } = renderWithProviders(
    <PhotoStep onRetake={() => {}} onPickGallery={() => {}} onCancelUpload={() => {}} onRetryUpload={() => {}} />,
  );

  expect(getByText('İnsanların yüzü ve okunabilir plakalar fotoğrafta görünmesin.')).toBeTruthy();
  expect(en['share.source.peopleNote']).toBe('Keep faces and readable licence plates out of the photo.');
  // What happens to its position data stays next to it.
  expect(getByText(/EXIF/)).toBeTruthy();
});

describe('PhotoStep cancelled upload (#676 SHARE-05)', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
  });

  it('shows a cancelled upload as stopped, with a retry that the user starts', () => {
    useShareDraftStore.getState().setPhoto({ uri: '/doc/parkio-store/draft-photo-1.jpg', width: 100, height: 80 });
    useShareDraftStore.getState().setUpload('cancelled', 0);
    const onRetryUpload = jest.fn();

    const { getByText, queryByText } = renderWithProviders(
      <PhotoStep onRetake={() => {}} onPickGallery={() => {}} onCancelUpload={() => {}} onRetryUpload={onRetryUpload} />,
    );

    expect(getByText('Yükleme iptal edildi')).toBeTruthy();
    expect(queryByText('Vazgeç')).toBeNull();
    fireEvent.press(getByText('Tekrar dene'));
    expect(onRetryUpload).toHaveBeenCalledTimes(1);
  });
});
