import { NotFoundError, UnauthorizedError } from '@parkio/api-client';
import type { CreateAppealRequest, ModerationAppeal } from '@parkio/types';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { apiErrorBody } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { AppealForm } from './AppealForm';

const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d5';
const NOTE_LABEL = 'Why should this decision be reconsidered? (optional)';
const EMPTY_NOTE_WARNING = 'You have not added a note. A short explanation helps us reconsider the decision.';

function appealFor(request: CreateAppealRequest): ModerationAppeal {
  return {
    id: '0b8f6c3a-0000-4000-8000-0000000000a5',
    appealUserId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
    caseId: request.caseId,
    note: request.note ?? null,
    status: 'OPEN',
    resolverModeratorId: null,
    resolutionNote: null,
    createdAt: '2026-06-13T12:00:00Z',
    resolvedAt: null,
  };
}

function renderForm(props: Partial<Parameters<typeof AppealForm>[0]> = {}, runtime = createTestAppRuntime()) {
  const submit = vi.fn(async (request: CreateAppealRequest) => appealFor(request));
  const onSubmitted = vi.fn();
  const { unmount } = renderWithProviders(
    <AppealForm caseId={CASE_ID} submit={submit} onSubmitted={onSubmitted} {...props} />,
    { runtime },
  );
  return { submit, onSubmitted, unmount };
}

describe('AppealForm', () => {
  it('asks before it sends an appeal without a note', async () => {
    const user = userEvent.setup();
    const { submit, onSubmitted } = renderForm();

    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(EMPTY_NOTE_WARNING);
    expect(submit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Send without a note' }));

    await waitFor(() => expect(submit).toHaveBeenCalledWith({ caseId: CASE_ID, note: null }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(EMPTY_NOTE_WARNING)).not.toBeInTheDocument();
  });

  it('counts a note of spaces as no note', async () => {
    const user = userEvent.setup();
    const { submit } = renderForm();

    await user.type(screen.getByLabelText(NOTE_LABEL), '   ');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    expect(await screen.findByText(EMPTY_NOTE_WARNING)).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('sends a note without asking', async () => {
    const user = userEvent.setup();
    const { submit } = renderForm();

    await user.type(screen.getByLabelText(NOTE_LABEL), 'The photo is mine');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith({ caseId: CASE_ID, note: 'The photo is mine' }),
    );
    expect(screen.queryByText(EMPTY_NOTE_WARNING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send without a note' })).not.toBeInTheDocument();
  });

  it('drops the question once a note is typed', async () => {
    const user = userEvent.setup();
    const { submit } = renderForm();

    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    expect(await screen.findByText(EMPTY_NOTE_WARNING)).toBeInTheDocument();

    await user.type(screen.getByLabelText(NOTE_LABEL), 'Wrong spot');

    expect(screen.queryByText(EMPTY_NOTE_WARNING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send without a note' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ caseId: CASE_ID, note: 'Wrong spot' }));
  });

  it('starts from a kept note and reports what is typed', async () => {
    const user = userEvent.setup();
    const onNoteChange = vi.fn();
    renderForm({ initialNote: 'Typed before', onNoteChange });

    const note = screen.getByLabelText(NOTE_LABEL);
    expect(note).toHaveValue('Typed before');
    await user.type(note, '!');

    expect(onNoteChange).toHaveBeenLastCalledWith('Typed before!');
  });

  it('sends one appeal when the button is pressed twice before the form can react', async () => {
    const user = userEvent.setup();
    const { submit, onSubmitted } = renderForm();
    await user.type(screen.getByLabelText(NOTE_LABEL), 'Please look again');

    const button = screen.getByRole('button', { name: 'Submit appeal' });
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('says that a missing decision may also be one about a shared spot', async () => {
    const user = userEvent.setup();
    const missing = new NotFoundError(apiErrorBody('CASE_NOT_FOUND', 'Case not found.'));
    renderForm({ submit: vi.fn(async () => Promise.reject(missing)) });

    await user.type(screen.getByLabelText(NOTE_LABEL), 'Please look again');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    expect(
      await screen.findByText('Case not found, or it is not about you or a spot you shared.'),
    ).toBeInTheDocument();
  });

  it('tells a failure once: in the form, or by a toast to a user who has left it', async () => {
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    let lose!: () => void;
    const submit = vi.fn(() => new Promise<never>((_, reject) => (lose = () => reject(new Error('offline')))));
    const { unmount } = renderForm({ submit, initialNote: 'Please look again' });

    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    lose();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not submit appeal.');
    expect(showError).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    unmount();
    await act(async () => lose());
    expect(showError).toHaveBeenCalledExactlyOnceWith('Could not submit appeal.');
  });

  it('still tells the outcome when the app session has ended while the appeal was on its way', async () => {
    // A suspended person appeals with a session of its own; the app's can end in another tab meanwhile.
    const user = userEvent.setup();
    const runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    let answer!: (appeal: ModerationAppeal) => void;
    const submit = vi.fn(() => new Promise<ModerationAppeal>((resolve) => (answer = resolve)));
    const { onSubmitted } = renderForm({ submit }, runtime);
    await user.type(screen.getByLabelText(NOTE_LABEL), 'The photo is mine');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    act(() => runtime.authStore.getState().clearSession());
    const appeal = appealFor({ caseId: CASE_ID });
    answer(appeal);

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(appeal));
  });

  it('still tells a failure when the app session has ended, which also takes the form off the page', async () => {
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    let lose!: () => void;
    const submit = vi.fn(() => new Promise<never>((_, reject) => (lose = () => reject(new Error('offline')))));
    const { unmount } = renderForm({ submit, initialNote: 'Please look again' }, runtime);
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    act(() => runtime.authStore.getState().clearSession());
    unmount();
    await act(async () => lose());

    expect(showError).toHaveBeenCalledExactlyOnceWith('Could not submit appeal.');
  });

  it('leaves a failure of its session to the owner of the form', async () => {
    const user = userEvent.setup();
    const revoked = new UnauthorizedError(apiErrorBody('TOKEN_REVOKED', 'Revoked.'));
    const onSessionError = vi.fn(() => true);
    const onClosed = vi.fn();
    renderForm({ submit: vi.fn(async () => Promise.reject(revoked)), onSessionError, onClosed });

    await user.type(screen.getByLabelText(NOTE_LABEL), 'Please look again');
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    await waitFor(() => expect(onSessionError).toHaveBeenCalledWith(revoked));
    expect(onClosed).not.toHaveBeenCalled();
    // The owner says why the session ended; the form adds no message of its own.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
