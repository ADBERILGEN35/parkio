import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import { PICKED_DESTINATION } from './savedPlacesTestDoubles';

const mockUpsertWork = jest.fn();

jest.mock('@/services/api', () => ({
  placesApi: { upsertWork: (...args: unknown[]) => mockUpsertWork(...args) },
}));

jest.mock('@/features/smart-parking-assistant/useQuickActionSources', () => ({
  useQuickActionSources: () => ({
    snapshot: { savedPlaces: [] },
    descriptors: [
      { kind: 'HOME', availability: 'UNCONFIGURED' },
      { kind: 'WORK', availability: 'UNCONFIGURED' },
    ],
    saved: { data: [] },
    favouriteDestinations: { data: [] },
    favouriteParking: { data: [] },
    recentDestinations: { data: [] },
    activeSession: { data: null },
    parkedCarAvailable: false,
  }),
}));

jest.mock('@/features/smart-parking-assistant/DestinationSearchSheet', () => ({
  DestinationSearchSheet: (props: never) => {
    const { PickerSheetDouble } = require('./savedPlacesTestDoubles');
    return <PickerSheetDouble {...(props as object)} />;
  },
}));

import { QuickActionsRow } from '@/features/smart-parking-assistant/QuickActionsRow';

/** #684: "İş ekle" used to open a plain search and save nothing. */
describe('QuickActionsRow saving home and work', () => {
  beforeEach(() => mockUpsertWork.mockReset());

  it('picks a place for unconfigured work and saves it as work', async () => {
    mockUpsertWork.mockResolvedValue({ id: 'w1' });
    const onSelectDestination = jest.fn();
    renderWithProviders(
      <QuickActionsRow
        enabled
        onSelectDestination={onSelectDestination}
        onParkedCar={jest.fn()}
        onSelectFavouriteParking={jest.fn()}
      />,
    );

    fireEvent.press(screen.getByText('İş ekle'));
    expect(screen.getByText('İş adresinizi seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));

    expect(await screen.findByText('İş adresiniz kaydedildi.')).toBeTruthy();
    expect(mockUpsertWork).toHaveBeenCalledWith({ ...PICKED_DESTINATION });
    expect(screen.queryByTestId('place-picker')).toBeNull();
    // Saving is not choosing a destination.
    expect(onSelectDestination).not.toHaveBeenCalled();
  });

  it('closes the sheet and says so when saving fails', async () => {
    mockUpsertWork.mockRejectedValue(new Error('503'));
    renderWithProviders(
      <QuickActionsRow
        enabled
        onSelectDestination={jest.fn()}
        onParkedCar={jest.fn()}
        onSelectFavouriteParking={jest.fn()}
      />,
    );
    fireEvent.press(screen.getByText('İş ekle'));
    fireEvent.press(screen.getByText('pick place'));

    expect(await screen.findByText('Kaydedilemedi. Lütfen tekrar deneyin.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('place-picker')).toBeNull());
  });
});
