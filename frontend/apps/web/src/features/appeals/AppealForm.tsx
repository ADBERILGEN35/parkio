import { zodResolver } from '@hookform/resolvers/zod';
import { APPEAL_NOTE_MAX_LENGTH, type CreateAppealRequest, type ModerationAppeal } from '@parkio/types';
import { Button, Input } from '@parkio/ui';
import { createAppealSchema, type CreateAppealFormValues } from '@parkio/validation';
import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { accountMutationKey, useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { reportsKeys } from '@/data/keys';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
import { isFinalAppealError, mapAppealError } from './appealErrors';

const TEXTAREA_CLASS =
  'w-full rounded-lg border border-control-border bg-surface px-md py-sm text-body-md text-on-surface shadow-sm placeholder:text-outline focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';

export interface AppealFormProps {
  readonly caseId: string;
  /** Files the appeal: with the app's session on "My reports", with the appeal session when suspended. */
  readonly submit: (request: CreateAppealRequest) => Promise<ModerationAppeal>;
  readonly onSubmitted: (appeal: ModerationAppeal) => void;
  /** The decision cannot be appealed any more (already appealed, or its period ended): read the list again. */
  readonly onClosed?: () => void;
  /** True when the failure ended the session that filed the appeal; the owner of the form then says why. */
  readonly onSessionError?: (error: unknown) => boolean;
  /** The note typed earlier for this decision, kept while a new session is opened. */
  readonly initialNote?: string;
  readonly onNoteChange?: (note: string) => void;
}

/**
 * The appeal of one decision, with an optional note (moderation-service stores at most
 * APPEAL_NOTE_MAX_LENGTH characters and refuses a longer one). An appeal without a note is sent only
 * once the user confirms it: a note is what lets the moderator see why the decision should change.
 */
export function AppealForm({
  caseId,
  submit,
  onSubmitted,
  onClosed,
  onSessionError,
  initialNote = '',
  onNoteChange,
}: AppealFormProps) {
  const { t } = useTranslation(['parking', 'common']);
  const noteCounterId = useId();
  const noteErrorId = useId();
  const [askedAboutEmptyNote, setAskedAboutEmptyNote] = useState(false);
  const [failureLeftToOwner, setFailureLeftToOwner] = useState(false);
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<CreateAppealFormValues>({
    resolver: zodResolver(createAppealSchema),
    defaultValues: { caseId, note: initialNote },
  });

  const submitRef = useRef<HTMLButtonElement>(null);
  // Set before the request goes: two presses in one moment, before the busy button shows, send one.
  const inFlight = useRef(false);
  const onPage = useOnPage();
  // Not `useAccountMutation`: a suspended person's app session can end before the answer, and the
  // outcome is told all the same.
  const { accountId, isAnotherSignedIn } = useSignedInAccount();
  const appealMutation = useMutation({
    mutationKey: accountMutationKey(reportsKeys.casesAboutMe(), accountId),
    mutationFn: (values: CreateAppealFormValues) =>
      submit({ caseId: values.caseId, note: values.note === '' ? null : values.note }),
    // Its result is read only by this form: nothing of it stays in the client once the form is gone.
    gcTime: 0,
    onSettled: () => {
      inFlight.current = false;
    },
    onSuccess: (appeal) => {
      if (isAnotherSignedIn()) return;
      showSuccess(t('parking:reports.appealSuccess'));
      onSubmitted(appeal);
    },
    onError: (error) => {
      if (isAnotherSignedIn()) return;
      if (onSessionError?.(error)) {
        setFailureLeftToOwner(true);
        return;
      }
      if (isFinalAppealError(error)) {
        // The list was stale: read it again so the decision no longer offers an appeal.
        onClosed?.();
        return;
      }
      if (!onPage.current) showError(t('parking:reports.appealError'));
    },
  });

  const send = (values: CreateAppealFormValues, withoutNote: boolean) => {
    if (values.note === '' && !withoutNote) {
      setAskedAboutEmptyNote(true);
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setAskedAboutEmptyNote(false);
    setFailureLeftToOwner(false);
    appealMutation.mutate(values);
  };
  const onSubmit = handleSubmit((values) => send(values, false));
  const onSendWithoutNote = handleSubmit((values) => {
    // This button goes away with its question: the keyboard goes on from the one that says "sending".
    submitRef.current?.focus();
    send(values, true);
  });

  const appealClosed = appealMutation.isError && isFinalAppealError(appealMutation.error);
  const noteLength = watch('note')?.length ?? 0;
  const noteField = register('note', {
    onChange: (event: { target: { value: string } }) => {
      setAskedAboutEmptyNote(false);
      onNoteChange?.(event.target.value);
    },
  });

  return (
    <>
      <form onSubmit={onSubmit}>
        <fieldset className="m-0 flex min-w-0 flex-col gap-sm border-0 p-0">
          <Input
            label={t('parking:reports.caseId')}
            readOnly
            className="font-mono"
            error={fieldErrorMessage(t, errors.caseId, { label: t('parking:reports.caseId') })}
            {...register('caseId')}
          />

          <label className="flex flex-col gap-xs text-label-sm text-on-surface-variant">
            {t('parking:reports.noteLabel')}
            <textarea
              rows={3}
              maxLength={APPEAL_NOTE_MAX_LENGTH}
              // Not `disabled`: the keyboard may be here, and the note stays readable.
              readOnly={appealMutation.isPending || appealClosed}
              aria-describedby={errors.note ? `${noteCounterId} ${noteErrorId}` : noteCounterId}
              aria-invalid={errors.note ? true : undefined}
              className={TEXTAREA_CLASS}
              {...noteField}
            />
          </label>
          <p id={noteCounterId} className="m-0 self-end text-label-sm text-on-surface-variant">
            {t('parking:reports.noteCounter', { count: noteLength, max: APPEAL_NOTE_MAX_LENGTH })}
          </p>
          {errors.note ? (
            <p id={noteErrorId} role="alert" className="m-0 text-label-sm text-error">
              {fieldErrorMessage(t, errors.note, {
                label: t('parking:reports.noteName'),
                max: APPEAL_NOTE_MAX_LENGTH,
              })}
            </p>
          ) : null}
          {askedAboutEmptyNote ? (
            <p role="alert" className="m-0 text-label-sm text-on-surface">
              {t('parking:reports.emptyNoteWarning')}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-sm">
            <Button ref={submitRef} type="submit" busy={appealMutation.isPending} aria-disabled={appealClosed}>
              {appealMutation.isPending ? t('parking:reports.submitting') : t('parking:reports.submitAppeal')}
            </Button>
            {askedAboutEmptyNote ? (
              <Button type="button" variant="outline" onClick={onSendWithoutNote}>
                {t('parking:reports.sendWithoutNote')}
              </Button>
            ) : null}
          </div>
        </fieldset>
      </form>
      {appealMutation.isError && !failureLeftToOwner ? (
        <div className="mt-sm">
          <FriendlyApiErrorMessage
            error={appealMutation.error}
            mapper={(error) => mapAppealError(error, t)}
            fallback={t('parking:reports.appealError')}
          />
        </div>
      ) : null}
    </>
  );
}
