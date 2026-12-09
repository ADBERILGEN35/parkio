import { renderWithProviders } from '@/test/renderWithProviders';
import { ReviewStep } from '../steps/ReviewStep';
import { useShareDraftStore } from '../state/shareDraftStore';

describe('ReviewStep preview', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
    useShareDraftStore.getState().setPhoto({ uri: '/doc/parkio-store/draft-photo-1.jpg', width: 100, height: 80 });
  });

  it('shows the description and the stated problems that will be published', () => {
    const store = useShareDraftStore.getState();
    store.setDescription('  Ağacın hemen önü  ');
    store.toggleViolationReason('GARAGE_ENTRANCE');
    store.toggleViolationReason('SIDEWALK');

    const { getByText } = renderWithProviders(<ReviewStep onRetryUpload={jest.fn()} />);

    expect(getByText('Ağacın hemen önü')).toBeTruthy();
    expect(getByText('Garaj girişi')).toBeTruthy();
    expect(getByText('Kaldırım üstü')).toBeTruthy();
  });

  it('adds nothing when neither is given', () => {
    const { queryByText } = renderWithProviders(<ReviewStep onRetryUpload={jest.fn()} />);

    expect(queryByText('Garaj girişi')).toBeNull();
  });
});
