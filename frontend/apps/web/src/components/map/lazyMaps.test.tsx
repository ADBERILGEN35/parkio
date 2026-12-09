import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LazySpotMap } from './lazyMaps';

vi.mock('./SpotMap', () => ({
  SpotMap: ({ ariaLabel }: { ariaLabel?: string }) => <div role="region" aria-label={ariaLabel} />,
}));

const pages = resolve(__dirname, '../../pages');

/** E2E-WE-06: these pages could not render any text before MapLibre had loaded. */
describe('small maps load when shown', () => {
  it.each(['SpotDetailPage.tsx', 'MunicipalFacilityLocationSection.tsx', 'UploadPage.tsx'])(
    '%s does not import a MapLibre map statically',
    (file) => {
      const source = readFileSync(resolve(pages, file), 'utf8');
      expect(source).not.toMatch(/from '@\/components\/map\/(SpotMap|MapPicker)'/);
    },
  );

  it('holds the map place while the map loads, then shows the map', async () => {
    render(<LazySpotMap latitude={38.42} longitude={27.14} height={240} ariaLabel="Spot location" />);

    expect(screen.getByTestId('map-placeholder')).toHaveStyle({ height: '240px' });
    expect(await screen.findByRole('region', { name: 'Spot location' })).toBeInTheDocument();
    expect(screen.queryByTestId('map-placeholder')).toBeNull();
  });
});
