import type { CaseAboutMe } from '@parkio/types';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/utils';
import { DecisionsAboutMe } from './DecisionsAboutMe';

const SPOT_ID = '0b8f6c3a-0000-4000-8000-0000000000s1';
const SPOT_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d3';
const ACCOUNT_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d4';

const spotRejection: CaseAboutMe = {
  id: SPOT_CASE_ID,
  reason: 'FAKE_PHOTO',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-06-13T11:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: SPOT_ID,
  appealDeadline: '2099-01-15T12:00:00Z',
};

const accountPenalty: CaseAboutMe = {
  id: ACCOUNT_CASE_ID,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'DEDUCT_POINTS',
  resolvedAt: '2026-06-12T11:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'USER',
  spotId: null,
  appealDeadline: '2099-01-14T12:00:00Z',
};

function renderList(cases: CaseAboutMe[], { showSpotLink = false } = {}) {
  const onAppeal = vi.fn();
  renderWithProviders(
    <DecisionsAboutMe cases={cases} selectedCaseId={null} onAppeal={onAppeal} showSpotLink={showSpotLink} />,
  );
  return { onAppeal };
}

describe('DecisionsAboutMe', () => {
  it('names a rejected spot as such, with its deadline and an appeal, and no penalty', async () => {
    const user = userEvent.setup();
    const { onAppeal } = renderList([spotRejection]);

    const item = screen.getByText('A spot you shared was rejected').closest('li')!;
    expect(within(item).getByText('Fake photo')).toBeInTheDocument();
    expect(within(item).getByText(/^Appeal by .*2099/)).toBeInTheDocument();
    // The account wording of the same action, and any penalty, is not what happened to a spot.
    expect(screen.queryByText('The report about you was upheld')).not.toBeInTheDocument();
    expect(item).not.toHaveTextContent(/points|trust/i);

    await user.click(within(item).getByRole('button', { name: 'Appeal this decision' }));
    expect(onAppeal).toHaveBeenCalledWith(SPOT_CASE_ID);
  });

  it('names a spot marked as risky as a decision about a shared spot', () => {
    renderList([{ ...spotRejection, resolutionAction: 'MARK_RISKY' }]);

    expect(screen.getByText('A spot you shared was marked as risky')).toBeInTheDocument();
  });

  it('labels the ABUSE_REPORT reason as misuse of the service on a decision about the user', () => {
    renderList([accountPenalty]);

    const item = screen.getByText('Points were deducted').closest('li')!;
    expect(within(item).getByText('Misuse of the service')).toBeInTheDocument();
    expect(within(item).queryByText('Abuse or harassment')).not.toBeInTheDocument();
  });

  it('says when the appeal period of a decision ended, and offers no appeal', () => {
    renderList([{ ...spotRejection, appealable: false, appealDeadline: '2026-07-13T11:00:00Z' }]);

    expect(screen.getByText(/^Appeal period ended: .*2026/)).toBeInTheDocument();
    expect(screen.queryByText(/^Appeal by/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Appeal this decision' })).not.toBeInTheDocument();
  });

  it('shows the state of a filed appeal instead of a deadline', () => {
    renderList([{ ...spotRejection, appealable: false, appealStatus: 'OPEN', appealDeadline: '2026-07-13T11:00:00Z' }]);

    expect(screen.getByText('Your appeal is being reviewed')).toBeInTheDocument();
    expect(screen.queryByText(/^Appeal period ended/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Appeal this decision' })).not.toBeInTheDocument();
  });

  it('shows a decision from a server without the new fields as before', () => {
    renderList([
      {
        id: ACCOUNT_CASE_ID,
        reason: 'SPAM_BEHAVIOR',
        resolutionAction: 'REJECT',
        resolvedAt: '2026-06-12T11:00:00Z',
        appealable: true,
        appealStatus: null,
      },
    ]);

    expect(screen.getByText('The report about you was upheld')).toBeInTheDocument();
    expect(screen.getByText('Spam')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Appeal this decision' })).toBeInTheDocument();
    expect(screen.queryByText(/^Appeal by|^Appeal period ended/)).not.toBeInTheDocument();
  });

  it('links a spot decision to its spot only where asked', () => {
    renderList([spotRejection, accountPenalty], { showSpotLink: true });

    expect(screen.getAllByRole('link', { name: 'View spot' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'View spot' })).toHaveAttribute('href', `/spots/${SPOT_ID}`);
  });

  it('offers no link to the spot by default', () => {
    renderList([spotRejection]);

    expect(screen.queryByRole('link', { name: 'View spot' })).not.toBeInTheDocument();
  });

  it('names a decision about a target this build does not know in general words', () => {
    renderList([{ ...spotRejection, targetType: 'PARKING_SESSION' }], { showSpotLink: true });

    expect(screen.getByText('A decision was made')).toBeInTheDocument();
    expect(screen.queryByText('A spot you shared was rejected')).not.toBeInTheDocument();
    expect(screen.queryByText('The report about you was upheld')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'View spot' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Appeal this decision' })).toBeInTheDocument();
  });
});
