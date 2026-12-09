import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A startup file that does not arrive: a weak connection, or a release between the page and its files.
vi.mock('./App', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

const reload = vi.fn();
const originalLocation = window.location;

describe('app startup', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload },
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('says so in both languages and offers a reload when the app cannot start', async () => {
    await import('./main');

    const reloadButton = await screen.findByRole('button', { name: 'Yeniden yükle / Reload' });
    expect(screen.getByRole('alert')).toHaveTextContent('Parkio açılamadı.');
    expect(screen.getByRole('alert')).toHaveTextContent('Parkio could not start.');

    reloadButton.click();

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
