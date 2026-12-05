import { fireEvent } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { DetailsStep } from '../steps/DetailsStep';

const VEHICLE_FIT_HINT_TR =
  'Uyanların tümünü seçin. Hatchback, profildeki küçük araçtır; kamyonete yalnızca “Tüm araçlar” uyar.';

/**
 * #811: the share form's sizes (parking-service `VehicleType`) and the profile's vehicle
 * (user-service `VehicleType`) are two lists. The chips keep their short names (one line); a hint
 * asks for every size that fits and names the two that differ from the profile.
 */
describe('share details: vehicle fit hint (#811)', () => {
  beforeEach(() => useShareDraftStore.getState().reset());

  it('keeps the size chips short and explains them in a hint, in Turkish', () => {
    const { getByText, getByRole } = renderWithProviders(
      <DetailsStep onEditLocation={() => undefined} />,
    );

    getByText(VEHICLE_FIT_HINT_TR);
    getByRole('button', { name: 'Hatchback' });
    getByRole('button', { name: 'Tüm araçlar' });
  });

  it('records the size itself when a chip is chosen', () => {
    const { getByRole } = renderWithProviders(<DetailsStep onEditLocation={() => undefined} />);

    fireEvent.press(getByRole('button', { name: 'Hatchback' }));

    expect(useShareDraftStore.getState().vehicleTypes).toEqual(['HATCHBACK']);
  });

  it('keeps the hint in English too', () => {
    expect(en['share.details.vehicleFitHint']).toBe(
      'Select all that fit. In your profile, a hatchback is “Small car”; only “All vehicles” fits a truck.',
    );
  });
});
