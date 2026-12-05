import { fireEvent } from '@testing-library/react-native';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useShareDraftStore } from '../state/shareDraftStore';
import { DetailsStep } from '../steps/DetailsStep';

/**
 * #811: the share form's sizes (parking-service `VehicleType`) and the profile's vehicle
 * (user-service `VehicleType`) are two lists. Each size names the profile vehicle it serves:
 * a hatchback is the profile's small car, and only "Tüm araçlar" takes a truck.
 */
describe('share details: vehicle fit names the profile vehicle (#811)', () => {
  beforeEach(() => useShareDraftStore.getState().reset());

  it('names the matching profile vehicle on each size, in Turkish', () => {
    const { getByText } = renderWithProviders(<DetailsStep onEditLocation={() => undefined} />);

    getByText('Hatchback (küçük araç)');
    getByText('Tüm araçlar (kamyonet dahil)');
    getByText('Sedan');
  });

  it('still records the size itself when a named option is chosen', () => {
    const { getByText } = renderWithProviders(<DetailsStep onEditLocation={() => undefined} />);

    fireEvent.press(getByText('Hatchback (küçük araç)'));

    expect(useShareDraftStore.getState().vehicleTypes).toEqual(['HATCHBACK']);
  });

  it('keeps the matching names in English, and the short names on spot chips', () => {
    expect(en['share.details.vehicle.HATCHBACK']).toBe('Hatchback (small car)');
    expect(en['share.details.vehicle.ANY']).toBe('All vehicles (incl. trucks)');
    // Spot cards keep the short glossary names; only the form spells the counterpart out.
    expect(tr['vehicle.HATCHBACK']).toBe('Hatchback');
    expect(tr['vehicle.ANY']).toBe('Tüm araçlar');
  });
});
