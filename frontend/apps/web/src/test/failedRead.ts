import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { API_BASE, apiErrorBody, server } from './server';

/** The next GET of `path` fails with a 500; the handlers registered before answer the ones after. */
export function failNextRead(path: string): void {
  server.use(
    http.get(
      `${API_BASE}${path}`,
      () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Internal error'), { status: 500 }),
      { once: true },
    ),
  );
}

/** Presses the page's (first) "Try again" under a failed read (E2E-WE-41). */
export async function pressRetry(name = 'Try again'): Promise<void> {
  const [button] = await screen.findAllByRole('button', { name });
  await userEvent.setup().click(button);
}
