import { useEffect } from 'react';
import { screen } from '@testing-library/react-native';
import { useLocale } from '@/i18n/LocaleProvider';
import { renderWithProviders } from '@/test/renderWithProviders';
import { AppText } from '../AppText';
import { Avatar } from '../Avatar';

function InEnglish({ children }: { children: React.ReactNode }) {
  const { locale, setLocale } = useLocale();
  useEffect(() => setLocale('en'), [setLocale]);
  return locale === 'en' ? <>{children}</> : null;
}

/** Upper-casing followed the device language, not the app language. */
describe('upper-case text', () => {
  it('keeps the dotted İ in a Turkish heading', () => {
    renderWithProviders(<AppText uppercase>Seviye yol haritası</AppText>);
    expect(screen.getByText('SEVİYE YOL HARİTASI')).toBeTruthy();
  });

  it('puts no dotted İ in an English heading', async () => {
    renderWithProviders(
      <InEnglish>
        <AppText uppercase>Community signal</AppText>
        <Avatar name="ian" />
      </InEnglish>,
    );
    expect(await screen.findByText('COMMUNITY SIGNAL')).toBeTruthy();
    expect(screen.getByText('I')).toBeTruthy();
  });
});
