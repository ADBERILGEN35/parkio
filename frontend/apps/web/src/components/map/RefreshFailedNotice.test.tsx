import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RefreshFailedNotice } from './RefreshFailedNotice';

const notice = (
  <RefreshFailedNotice
    message="Could not refresh."
    retryLabel="Try again"
    onRetry={() => undefined}
    testId="notice"
  />
);

describe('RefreshFailedNotice', () => {
  it('mounts its live region empty, so that the sentence put into it afterwards is announced', () => {
    const first = document.createElement('div');
    first.innerHTML = renderToStaticMarkup(notice);
    const region = first.querySelector('[role="status"]');
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();

    render(notice);

    expect(screen.getByRole('status')).toHaveTextContent('Could not refresh.');
  });
});
