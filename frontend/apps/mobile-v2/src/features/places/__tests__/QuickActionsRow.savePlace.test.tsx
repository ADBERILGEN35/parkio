import { AccessibilityInfo } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { meKeys } from '@/data/keys';
import { renderWithProviders } from '@/test/renderWithProviders';
import { PICKED_DESTINATION } from './savedPlacesTestDoubles';

const mockUpsertWork = jest.fn();
const mockUpsertHome = jest.fn();

jest.mock('@/services/api', () => ({
  placesApi: {
    upsertWork: (...args: unknown[]) => mockUpsertWork(...args),
    upsertHome: (...args: unknown[]) => mockUpsertHome(...args),
  },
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

/** #684: "Ev ekle" and "İş ekle" used to open a plain search and save nothing. */
describe('QuickActionsRow saving home and work', () => {
  beforeEach(() => {
    mockUpsertWork.mockReset();
    mockUpsertHome.mockReset();
  });

  it('picks a place for unconfigured home, saves it as home and refreshes Smart Return', async () => {
    mockUpsertHome.mockResolvedValue({ id: 'h1' });
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const onSelectDestination = jest.fn();
    const { queryClient } = renderWithProviders(
      <QuickActionsRow
        enabled
        onSelectDestination={onSelectDestination}
        onParkedCar={jest.fn()}
        onSelectFavouriteParking={jest.fn()}
      />,
    );
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

    fireEvent.press(screen.getByText('Ev ekle'));
    expect(screen.getByText('Ev adresinizi seçin')).toBeTruthy();
    fireEvent.press(screen.getByText('pick place'));

    expect(await screen.findByText('Ev adresiniz kaydedildi.')).toBeTruthy();
    expect(mockUpsertHome).toHaveBeenCalledWith({ ...PICKED_DESTINATION });
    expect(mockUpsertWork).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: meKeys.smartReturn() });
    // Read out on both platforms: a live region on Android, an announcement on iOS.
    expect(screen.getByTestId('assistant-saved-place-notice-region').props.accessibilityLiveRegion).toBe('polite');
    expect(announce).toHaveBeenCalledWith('Ev adresiniz kaydedildi.');
    expect(screen.queryByTestId('place-picker')).toBeNull();
    expect(onSelectDestination).not.toHaveBeenCalled();
    announce.mockRestore();
  });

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
  // MMAP-20 (d): a second tap before the first answer used to save twice.
  it('saves once for two quick taps on the same pick', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mockUpsertHome.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderWithProviders(
      <QuickActionsRow
        enabled
        onSelectDestination={jest.fn()}
        onParkedCar={jest.fn()}
        onSelectFavouriteParking={jest.fn()}
      />,
    );
    fireEvent.press(screen.getByText('Ev ekle'));
    fireEvent.press(screen.getByText('pick place'));
    fireEvent.press(screen.getByText('pick place'));
    await waitFor(() => expect(mockUpsertHome).toHaveBeenCalled());
    resolve({ id: 'h1' });
    expect(await screen.findByText('Ev adresiniz kaydedildi.')).toBeTruthy();
    expect(mockUpsertHome).toHaveBeenCalledTimes(1);
  });
});
