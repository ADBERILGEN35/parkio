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

/** PG-12: a notice comes only when a place was found, so there may be nothing to wait for. */
describe('what the banner says about the evening check', () => {
  const at = (hours: number, minutes: number) => new Date(2026, 11, 23, hours, minutes).toISOString();
  const says = (check: Partial<SmartReturnSettings>, words: string) => {
    const plan = { ...settings, todayStatus: 'LEFT_BY_CAR', ...check } as SmartReturnSettings;
    renderWithProviders(<SmartReturnBanner settings={plan} onPress={jest.fn()} onDismiss={jest.fn()} />);
    expect(screen.getByText(words)).toBeOnTheScreen();
  };

  it('promises a notice only for a free place', () => {
    says({ todayReturnCheckCompletedAt: null }, 'Dönüşten 15 dk önce çevreye bakacağız; boş yer varsa haber vereceğiz.');
  });

  it('says that the check runs', () => {
    says({ todayStatus: 'RETURN_CHECK_IN_PROGRESS' }, tr['smartReturn.today.checking']);
  });

  it('says that nothing was free', () => {
    says({ todayReturnCheckCompletedAt: at(18, 15) }, 'Evinizin çevresine baktık, boş yer yoktu (18:15).');
  });

  it('says that a notice was sent', () => {
    says(
      { todayReturnCheckCompletedAt: at(18, 15), todayNotificationSentAt: at(18, 15) },
      'Evinizin çevresine baktık, bildirim gönderdik (18:15).',
    );
  });

  it.each([
    ['an hour after the return', at(19, 30), 'Evinizin çevresine baktık, boş yer yoktu (19:30).'],
    ['more than an hour after it', at(19, 31), 'Bugünkü kontrol zamanında yapılamadı.'],
  ])('says of a check that ended %s whether it looked at all', (_case, endedAt, words) => {
    says({ todayReturnCheckCompletedAt: endedAt }, words);
  });
});
