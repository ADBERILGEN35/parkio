import { useQuery } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, withLocale } from '@/test/utils';
import { RETRY_WAIT_LIMIT_MS, RetryableErrorAlert } from './RetryableErrorAlert';

/** Answers the reads one by one: each call waits until the test settles it. */
function controlledReads() {
  const pending: Array<{ resolve: (value: string) => void; reject: (error: Error) => void }> = [];
  const next = async () => {
    await waitFor(() => expect(pending.length).toBeGreaterThan(0));
    return pending.shift()!;
  };
  return {
    fetch: () =>
      new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
    async fail() {
      (await next()).reject(new Error('offline'));
    },
    async succeed(value: string) {
      (await next()).resolve(value);
    },
  };
}

/** A region as the pages build it: its heading, then the alert, the loading state or the content. */
function Harness({ fetch }: { fetch: () => Promise<string> }) {
  const query = useQuery({ queryKey: ['retryable-error-alert'], queryFn: fetch });
  return (
    <>
      <button type="button" onClick={() => void query.refetch()}>
        Refresh in the background
      </button>
      <section aria-labelledby="figures-heading">
        <h2 id="figures-heading">Daily figures</h2>
        {query.isError ? (
          <RetryableErrorAlert error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
        ) : query.isSuccess ? (
          <p>{query.data}</p>
        ) : (
          <p>Loading</p>
        )}
      </section>
    </>
  );
}

/** A first read that failed: the page has nothing else to show. */
async function renderFirstLoadFailed(retryName = 'Try again') {
  const reads = controlledReads();
  renderWithProviders(<Harness fetch={reads.fetch} />);
  await reads.fail();
  return { reads, retry: await screen.findByRole('button', { name: retryName }) };
}

/** A refresh that failed after a read that worked: the alert stays while it asks again. */
async function renderRefreshFailed(retryName = 'Try again') {
  const reads = controlledReads();
  const user = userEvent.setup();
  renderWithProviders(<Harness fetch={reads.fetch} />);
  await reads.succeed('40 spots');
  await screen.findByText('40 spots');
  await user.click(screen.getByRole('button', { name: 'Refresh in the background' }));
  await reads.fail();
  return { reads, user, retry: await screen.findByRole('button', { name: retryName }) };
}

const heading = () => screen.getByRole('heading', { name: 'Daily figures' });

describe('RetryableErrorAlert while the alert stays shown', () => {
  it('keeps the keyboard on the button while it asks again, and asks once', async () => {
    const { reads, user, retry } = await renderRefreshFailed();
    retry.focus();

    await user.keyboard('{Enter}');

    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(retry).toBeEnabled();
    expect(retry).toHaveFocus();
    // A second press while the read runs sends nothing: the next answer settles the only read.
    await user.keyboard('{Enter}');
    await reads.fail();
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'false'));
    expect(retry).toHaveFocus();
    await user.keyboard('{Enter}');
    await reads.succeed('42 spots');
    expect(await screen.findByText('42 spots')).toBeInTheDocument();
  });

  it('says that it is trying again, and announces a failed retry with a new alert', async () => {
    const { reads, user, retry } = await renderRefreshFailed();
    const firstAlert = screen.getByRole('alert');
    expect(screen.getByRole('status')).toHaveTextContent('');

    await user.click(retry);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Trying again…'));
    await reads.fail();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(''));
    const secondAlert = screen.getByRole('alert');
    expect(secondAlert).toHaveTextContent('Something went wrong. Please try again.');
    // A new element: screen readers read a live alert when it is inserted, not when it stays.
    expect(secondAlert).not.toBe(firstAlert);
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    const { reads, user, retry } = await renderRefreshFailed('Tekrar dene');

    await user.click(retry);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Yeniden deneniyor…'));
    await reads.fail();
  });
});

describe('RetryableErrorAlert when the page shows its loading state instead', () => {
  it('moves the focus to the region heading, back to the button on a new failure, and keeps it on success', async () => {
    const { reads, retry } = await renderFirstLoadFailed();
    const user = userEvent.setup();
    retry.focus();

    await user.keyboard('{Enter}');

    expect(await screen.findByText('Loading')).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveFocus());

    await reads.fail();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus());

    await user.keyboard('{Enter}');
    await reads.succeed('42 spots');

    expect(await screen.findByText('42 spots')).toBeInTheDocument();
    expect(heading()).toHaveFocus();
  });

  it('leaves the focus alone when it was somewhere else', async () => {
    const { reads, retry } = await renderRefreshFailed();
    const elsewhere = screen.getByRole('button', { name: 'Refresh in the background' });
    elsewhere.focus();
    // A click that does not move the keyboard, as a pointer on another device would.
    retry.click();

    await reads.succeed('42 spots');

    expect(await screen.findByText('42 spots')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(elsewhere).toHaveFocus();
  });
});

describe('RetryableErrorAlert with a retry that misbehaves', () => {
  const offline = new Error('offline');

  it('keeps the alert and the button when the retry throws, and announces it again', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn(() => {
      throw new Error('refetch is not available');
    });
    renderWithProviders(<RetryableErrorAlert error={offline} onRetry={onRetry} retrying={false} />);
    const firstAlert = screen.getByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toHaveAttribute('aria-disabled', 'false');
    expect(screen.getByRole('alert')).not.toBe(firstAlert);
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('waits for a returned promise, and is ready again when it rejects', async () => {
    const user = userEvent.setup();
    let reject: (error: Error) => void = () => undefined;
    const onRetry = vi.fn(
      () =>
        new Promise((_resolve, rejectRetry) => {
          reject = rejectRetry;
        }),
    );
    renderWithProviders(<RetryableErrorAlert error={offline} onRetry={onRetry} retrying={false} />);
    const firstAlert = screen.getByRole('alert');
    const retry = screen.getByRole('button', { name: 'Try again' });

    await user.click(retry);
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Trying again…');
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    await act(async () => reject(new Error('still offline')));

    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'false'));
    expect(screen.getByRole('alert')).not.toBe(firstAlert);
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('does not stay inert when the retry never ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onRetry = vi.fn();
      // A page whose flag stays on: the read hangs, or nothing resets it.
      renderWithProviders(<RetryableErrorAlert error={offline} onRetry={onRetry} retrying />);
      const retry = screen.getByRole('button', { name: 'Try again' });
      await user.click(retry);
      expect(onRetry).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(RETRY_WAIT_LIMIT_MS));

      expect(retry).toHaveAttribute('aria-disabled', 'false');
      await user.click(retry);
      expect(onRetry).toHaveBeenCalledTimes(1);
      // The new press waits again, and the limit starts again from it.
      expect(retry).toHaveAttribute('aria-disabled', 'true');
      act(() => vi.advanceTimersByTime(RETRY_WAIT_LIMIT_MS - 1_000));
      await user.click(retry);
      expect(onRetry).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(1_000));
      expect(retry).toHaveAttribute('aria-disabled', 'false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the last press only: an earlier promise settling late does not end it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let settleFirst!: () => void;
      const first = new Promise<void>((resolve) => {
        settleFirst = resolve;
      });
      const second = new Promise<void>(() => {});
      const onRetry = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
      renderWithProviders(<RetryableErrorAlert error={offline} onRetry={onRetry} retrying={false} />);
      const retry = screen.getByRole('button', { name: 'Try again' });

      await user.click(retry);
      act(() => vi.advanceTimersByTime(RETRY_WAIT_LIMIT_MS));
      await user.click(retry);
      expect(onRetry).toHaveBeenCalledTimes(2);
      expect(retry).toHaveAttribute('aria-disabled', 'true');

      await act(async () => {
        settleFirst();
        await first;
      });
      expect(retry).toHaveAttribute('aria-disabled', 'true');
    } finally {
      vi.useRealTimers();
    }
  });
});
