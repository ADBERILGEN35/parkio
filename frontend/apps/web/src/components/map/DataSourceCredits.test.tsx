import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { describe, expect, it } from 'vitest';
import { renderWithProviders, withLocale } from '@/test/utils';
import { DataSourceCredits } from './DataSourceCredits';

const LICENCES = [
  'https://acikveri.bizizmir.com/tr/license',
  'https://data.ibb.gov.tr/license',
  'https://www.openstreetmap.org/copyright',
];

describe('DataSourceCredits', () => {
  it('opens the credits that the licences of the car park data ask for', async () => {
    const { container } = renderWithProviders(<DataSourceCredits />);
    const [first] = screen.getAllByRole('link', { hidden: true });
    expect(first).not.toBeVisible();

    await userEvent.setup().click(screen.getByText('Data sources and licences'));

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(LICENCES);
    expect(links.map((link) => link.textContent)).toEqual([
      'Izmir Metropolitan Municipality Open Data Licence (CC BY 4.0)',
      'Istanbul Metropolitan Municipality Open Data Licence',
      '© OpenStreetMap contributors (ODbL)',
    ]);
    for (const link of links) {
      expect(link).toBeVisible();
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(container).toHaveTextContent(
      'The data shown here has been edited. Parkio is not affiliated with these institutions.',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('gives them in Turkish too', async () => {
    await withLocale('tr');
    renderWithProviders(<DataSourceCredits />);
    expect(screen.getByText('Veri kaynakları ve lisanslar')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { hidden: true }).map((link) => link.textContent)).toEqual([
      'İzmir Büyükşehir Belediyesi Açık Veri Lisansı (CC BY 4.0)',
      'İstanbul Büyükşehir Belediyesi Açık Veri Lisansı',
      '© OpenStreetMap katkıda bulunanlar (ODbL)',
    ]);
  });
});
