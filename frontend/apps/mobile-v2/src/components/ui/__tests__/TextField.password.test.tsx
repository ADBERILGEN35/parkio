import { fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import { TextField } from '../TextField';

/** A password that is shown is ordinary text to the keyboard: it must not "correct" it. */
describe('password field', () => {
  it('is written exactly as typed, hidden and shown', () => {
    renderWithProviders(<TextField label="Şifre" password value="" />);
    const typedAsIs = { autoCapitalize: 'none', autoCorrect: false, spellCheck: false };

    expect(screen.getByLabelText('Şifre').props).toMatchObject({ ...typedAsIs, secureTextEntry: true });

    fireEvent.press(screen.getByRole('button', { name: tr['auth.passwordShow'] }));
    expect(screen.getByLabelText('Şifre').props).toMatchObject({ ...typedAsIs, secureTextEntry: false });
  });

  it('leaves the keyboard of other fields alone', () => {
    renderWithProviders(<TextField label="Ad" value="" />);

    expect(screen.getByLabelText('Ad').props.autoCapitalize).toBeUndefined();
  });
});
