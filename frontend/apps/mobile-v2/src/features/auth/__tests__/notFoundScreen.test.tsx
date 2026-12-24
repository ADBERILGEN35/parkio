import type { ReactNode } from 'react';
import { screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import NotFound from '../../../../app/+not-found';

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}));

/** MB-27: any unknown link was answered with "Bu yer artık mevcut değil.", as if a spot had gone. */
it('says that the page does not exist, as the web does', () => {
  renderWithProviders(<NotFound />);

  expect(screen.getByRole('header', { name: 'Sayfa bulunamadı' })).toBeOnTheScreen();
  expect(
    screen.getByText('Bu Parkio sayfası mevcut değil veya bağlantı artık geçerli değil.'),
  ).toBeOnTheScreen();
  expect(screen.queryByText('Bu yer artık mevcut değil.')).toBeNull();
});
