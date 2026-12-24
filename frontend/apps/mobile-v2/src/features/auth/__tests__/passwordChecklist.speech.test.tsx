import { screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { PasswordChecklist } from '../PasswordChecklist';

/** Which rule is met was shown by an icon and its colour only; the words are the web's. */
describe('password rules for a screen reader', () => {
  const upper = tr['auth.passwordRule.upper'];
  const digit = tr['auth.passwordRule.digit'];

  it('says for each rule whether the password meets it', () => {
    renderWithProviders(<PasswordChecklist password="PARK" />);

    expect(screen.getByLabelText(`Tamam: ${upper}`)).toBeOnTheScreen();
    expect(screen.getByLabelText(`Gerekli: ${digit}`)).toBeOnTheScreen();
  });

  it('reads each rule as one element', () => {
    renderWithProviders(<PasswordChecklist password="" />);

    const rule = screen.getByLabelText(`Gerekli: ${digit}`);
    expect(rule.props.accessible).toBe(true);
    expect(screen.getAllByLabelText(/^Gerekli: /)).toHaveLength(5);
  });
});
