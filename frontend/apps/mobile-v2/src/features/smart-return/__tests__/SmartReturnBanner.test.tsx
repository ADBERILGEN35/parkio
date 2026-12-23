import { screen, within } from '@testing-library/react-native';
import type { SmartReturnSettings } from '@parkio/types';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { SmartReturnBanner, SmartReturnOutcomeBanner } from '../SmartReturnBanner';

const settings = {
  todayStatus: 'RETURN_PLANNED',
  todayExpectedReturnAt: new Date(2026, 11, 23, 18, 30).toISOString(),
  reminderLeadMinutes: 15,
} as unknown as SmartReturnSettings;

/** MM-20 (c): a button inside a button cannot be reached with a screen reader. */
describe('the Smart Return banners for a screen reader', () => {
  const closeStandsAlone = (row: ReturnType<typeof screen.getByLabelText>) => {
    expect(screen.getByLabelText(tr['common.close'])).toBeOnTheScreen();
    expect(within(row).queryByLabelText(tr['common.close'])).toBeNull();
  };

  it('says the time and the lead, and keeps the close button beside the row', () => {
    renderWithProviders(<SmartReturnBanner settings={settings} onPress={jest.fn()} onDismiss={jest.fn()} />);
    closeStandsAlone(screen.getByLabelText(/18:30.*15/));
  });

  it('says what the outcome offers, and keeps the close button beside the row', () => {
    renderWithProviders(<SmartReturnOutcomeBanner onPress={jest.fn()} onDismiss={jest.fn()} />);
    closeStandsAlone(
      screen.getByLabelText(`${tr['smartReturn.title']}, ${tr['smartReturn.outcome.nearHome']}`),
    );
  });
});
