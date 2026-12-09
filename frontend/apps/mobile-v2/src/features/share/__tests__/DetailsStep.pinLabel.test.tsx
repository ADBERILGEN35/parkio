import { renderWithProviders } from '@/test/renderWithProviders';
import { DetailsStep } from '../steps/DetailsStep';
import { useShareDraftStore } from '../state/shareDraftStore';

const moved = { latitude: 38.4301, longitude: 27.1402 };
const gps = { latitude: 38.4237, longitude: 27.1428 };

describe('DetailsStep location line', () => {
  beforeEach(() => {
    useShareDraftStore.getState().reset();
  });

  it('says the pin was corrected by hand after a manual move', () => {
    useShareDraftStore.getState().setLocation(moved, { manual: true });

    const { getByText } = renderWithProviders(<DetailsStep onEditLocation={jest.fn()} />);

    expect(getByText(/Pin elle düzeltildi/)).toBeTruthy();
  });

  it('no longer says so once "go to my location" put the pin back on the GPS fix', () => {
    useShareDraftStore.getState().setLocation(moved, { manual: true });
    useShareDraftStore.getState().setLocation(gps, { source: 'gps' });

    const { queryByText, getByText } = renderWithProviders(<DetailsStep onEditLocation={jest.fn()} />);

    expect(getByText(/38\.42370, 27\.14280/)).toBeTruthy();
    expect(queryByText(/Pin elle düzeltildi/)).toBeNull();
    expect(useShareDraftStore.getState().manualLocationEdited).toBe(false);
  });
});
